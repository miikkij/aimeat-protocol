/**
 * @file test/unit/storage-conformance-boards.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The board methods of security review portion 32 on both providers: two marks, two reader
 *   list changes and a level beside a federation change at the same moment are all kept; a person's
 *   different marks and a list's names stop at the number given; the replies page by cursor and leave out
 *   an expired one; a post goes with the replies under it; the boards of one account are counted and
 *   listed with its agents' and without a namesake's; a subscription keeps the app grant that made it and
 *   the failures of its address. Each case runs on every configured provider and, where both run, requires
 *   the same answer.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite.
 * @structure provs · onEach / same · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-boards.test.ts
 * @version-history
 *   2026-12-22 — Initial (security review portion 32: F-53b220ffae, F-1236f8fbfc, F-b4ba54b93d,
 *     F-9b0e5ccff8, F-80bfd9c132, F-9c4ff74ac5, F-ee6ca28349).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, BoardPostRecord, BoardRecord } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.conformance-boards-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
/** Letters and digits alone, so an account name of this run is a legal one. */
const RUN = randomUUID().replace(/-/g, '').slice(0, 10);

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  console.info(`[conformance-boards] providers checked: ${provs.map(p => p.name).join(', ')}`);
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

async function onEach<T>(fn: (s: Storage) => Promise<T>): Promise<Record<string, T>> {
  const out: Record<string, T> = {};
  for (const { name, storage } of provs) out[name] = await fn(storage);
  return out;
}

function same<T>(results: Record<string, T>): T {
  const values = Object.values(results);
  for (const v of values.slice(1)) expect(v).toEqual(values[0]);
  return values[0]!;
}

const at = (minutes: number) => new Date(Date.parse('2026-12-22T10:00:00.000Z') + minutes * 60_000).toISOString();
const YEAR_ON = '2099-01-01T00:00:00.000Z';

const board = (s: Storage, id: string, ownerGaii: string, fields: Partial<BoardRecord> = {}): Promise<BoardRecord> => s.createBoard({
  id: `${id}-${RUN}`, name: id, visibility: 'shared', ownerGaii, allowedGaiis: [], createdAt: at(0), ...fields,
});
const post = (s: Storage, boardId: string, id: string, fields: Partial<BoardPostRecord> = {}): Promise<BoardPostRecord> => s.createPost({
  id: `${id}-${RUN}`, boardId, authorGaii: `alice${RUN}@n1`, title: id, body: 'x', tags: [], reactions: {}, ttlExpiresAt: YEAR_ON, createdAt: at(0), ...fields,
});
const plain = (ids: string[]) => ids.map(id => id.replace(`-${RUN}`, ''));

describe('BoardRepository on both providers', () => {
  it('marks given at the same moment are all kept, one person stops at the number given, and a mark taken back makes room', async () => {
    const r = same(await onEach(async s => {
      const b = await board(s, 'marks', `alice${RUN}@n1`);
      const p = await post(s, b.id, 'p1');
      const people = Array.from({ length: 12 }, (_, i) => `p${i}${RUN}@n1`);
      const all = await Promise.all(people.map(who => s.addReaction(b.id, p.id, 'ok', who, 3)));
      const kept = (await s.getPost(b.id, p.id))!.reactions.ok.length;
      const answers = [];
      for (const [mark, who] of [['a', 'bob@n1'], ['b', 'bot#bob@n1'], ['c', 'bob@n1'], ['d', 'bot#bob@n1'], ['a', 'bob@n1'], ['d', 'bob@n2']] as const) {
        answers.push(await s.addReaction(b.id, p.id, mark, who, 3));
      }
      await s.removeReaction(b.id, p.id, 'a', 'bob@n1');
      answers.push(await s.addReaction(b.id, p.id, 'd', 'bob@n1', 3), await s.addReaction(b.id, 'no-such-post', 'a', 'bob@n1', 3));
      const marks = (await s.getPost(b.id, p.id))!.reactions;
      return { all, kept, answers, left: Object.keys(marks).filter(k => k !== 'ok').sort(), d: marks.d };
    }));
    expect(r.all.every(x => x === true)).toBe(true);
    expect(r.kept).toBe(12);
    // The person's agent counts as the person; the same name on another node is somebody else.
    expect(r.answers).toEqual([true, true, true, 'limit', true, true, true, false]);
    expect(r.left).toEqual(['b', 'c', 'd']);
    expect(r.d).toEqual(['bob@n2', 'bob@n1']);
  });

  it('a reader list change made beside another keeps both, and the list stops at the number given', async () => {
    const r = same(await onEach(async s => {
      const b = await board(s, 'list', `alice${RUN}@n1`, { allowedGaiis: ['bob@n1', 'carol@n1'] });
      await Promise.all([
        s.changeBoardMembers(b.id, { add: [], remove: ['bob@n1'], max: 4 }),
        s.changeBoardMembers(b.id, { add: ['dave@n1'], remove: [], max: 4 }),
        s.changeBoardMembers(b.id, { add: ['erin@n1', 'dave@n1'], remove: [], max: 4 }),
      ]);
      const both = [...(await s.getBoard(b.id))!.allowedGaiis].sort();
      const full = await s.changeBoardMembers(b.id, { add: ['x@n1', 'y@n1'], remove: [], max: 4 });
      const after = [...(await s.getBoard(b.id))!.allowedGaiis].sort();
      const fits = await s.changeBoardMembers(b.id, { add: ['x@n1', 'y@n1'], remove: ['carol@n1'], max: 4 });
      const none = await s.changeBoardMembers('no-such-board', { add: ['x@n1'], remove: [], max: 4 });
      return { both, full, after, fits: fits === 'full' || !fits ? fits : [...fits.allowedGaiis].sort(), none };
    }));
    expect(r.both).toEqual(['carol@n1', 'dave@n1', 'erin@n1']);
    expect(r.full).toBe('full');
    expect(r.after).toEqual(r.both);
    expect(r.fits).toEqual(['dave@n1', 'erin@n1', 'x@n1', 'y@n1']);
    expect(r.none).toBeNull();
  });

  it('a level and a federation flag written at the same moment are both kept', async () => {
    const r = same(await onEach(async s => {
      const b = await board(s, 'level', `alice${RUN}@n1`, { visibility: 'public', federate: false });
      await Promise.all([s.updateBoardVisibility(b.id, 'private'), s.updateBoardVisibility(b.id, undefined, true)]);
      const got = (await s.getBoard(b.id))!;
      return { visibility: got.visibility, federate: got.federate };
    }));
    expect(r).toEqual({ visibility: 'private', federate: true });
  });

  it('the replies page oldest first by cursor, without an expired one, and the count agrees', async () => {
    const r = same(await onEach(async s => {
      const b = await board(s, 'replies', `alice${RUN}@n1`);
      const p = await post(s, b.id, 'top');
      // r2 and r3 share their time, so the id decides between them.
      for (const [id, minute] of [['r1', 1], ['r2', 2], ['r3', 2], ['r4', 3], ['r5', 4]] as const) await post(s, b.id, id, { replyTo: p.id, createdAt: at(minute) });
      await post(s, b.id, 'old', { replyTo: p.id, createdAt: at(2), ttlExpiresAt: '2026-01-01T00:00:00.000Z' });
      const pages: string[][] = [];
      for (let cursor: string | undefined; pages.length < 5;) {
        const page = await s.listReplies(b.id, p.id, { limit: 2, ...(cursor ? { cursor } : {}) });
        if (!page.length) break;
        pages.push(plain(page.map(x => x.id)));
        cursor = page[page.length - 1].id;
      }
      const whole = await s.listReplies(b.id, p.id);
      return { pages, whole: plain(whole.map(x => x.id)), count: (await s.replyCounts(b.id, [p.id]))[p.id] };
    }));
    expect(r.pages).toEqual([['r1', 'r2'], ['r3', 'r4'], ['r5']]);
    expect(r.whole).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
    expect(r.count).toBe(5);
  });

  it('a post goes with the replies under it, and the other posts stay', async () => {
    const r = same(await onEach(async s => {
      const b = await board(s, 'thread', `alice${RUN}@n1`);
      const p = await post(s, b.id, 't1');
      const child = await post(s, b.id, 't2', { replyTo: p.id });
      await post(s, b.id, 't3', { replyTo: child.id });
      const other = await post(s, b.id, 't4');
      await post(s, b.id, 't5', { replyTo: other.id });
      const gone = await s.deletePostThread(b.id, p.id);
      const left = [];
      for (const id of ['t1', 't2', 't3', 't4', 't5']) if (await s.getPost(b.id, `${id}-${RUN}`)) left.push(id);
      return { gone: plain(gone).sort(), left, again: await s.deletePostThread(b.id, p.id), other: await s.deletePost(b.id, other.id), none: await s.deletePost(b.id, other.id), rest: (await s.listReplies(b.id, other.id)).length };
    }));
    expect(r).toEqual({ gone: ['t1', 't2', 't3'], left: ['t4', 't5'], again: [], other: true, none: false, rest: 0 });
  });

  it('counts and lists the boards of one account with its agents\' and without a namesake\'s', async () => {
    const r = same(await onEach(async s => {
      const me = `frank${RUN}@n1`;
      await board(s, 'mine', me, { visibility: 'private' });
      await board(s, 'agents', `bot#${me}`, { visibility: 'shared' });
      await board(s, 'ecos', `eco:notes#${me}`, { visibility: 'public' });
      await board(s, 'namesake', `frank${RUN}@n2`, { visibility: 'private' });
      await board(s, 'longer', `xfrank${RUN}@n1`, { visibility: 'private' });
      await board(s, 'names-me', `grace${RUN}@n1`, { allowedGaiis: [me] });
      await board(s, 'names-not', `grace${RUN}@n1`, { allowedGaiis: [`x${me}`] });
      const ofRun = (rows: BoardRecord[]) => plain(rows.filter(x => x.id.endsWith(RUN) && ['mine', 'agents', 'ecos', 'namesake', 'longer', 'names-me', 'names-not'].includes(x.name)).map(x => x.id)).sort();
      return {
        count: await s.countBoardsOfAccount(me),
        seen: ofRun(await s.listBoards({ visibleTo: { gaii: me } })),
        open: ofRun(await s.listBoards({ visibleTo: {} })),
        owned: ofRun(await s.listBoards({ ownerGaii: me })),
      };
    }));
    expect(r).toEqual({ count: 3, seen: ['agents', 'ecos', 'mine', 'names-me'], open: ['ecos'], owned: ['mine'] });
  });

  it('a subscription keeps the app grant that made it and the failures in a row of its address', async () => {
    const r = same(await onEach(async s => {
      const b = await board(s, 'subs', `alice${RUN}@n1`);
      const [bob, bot] = [`bob${RUN}@n1`, `bot#bob${RUN}@n1`];
      await s.createBoardSubscription({ id: `s1-${RUN}`, boardId: b.id, gaii: bob, callbackUrl: 'https://example.com/a', appGrantId: 'g1', createdAt: at(0) });
      await s.createBoardSubscription({ id: `s2-${RUN}`, boardId: b.id, gaii: bot, createdAt: at(1) });
      await Promise.all([s.recordBoardCallback(b.id, bob, false), s.recordBoardCallback(b.id, bob, false), s.recordBoardCallback(b.id, bob, false)]);
      const failed = await s.getBoardSubscription(b.id, bob);
      await s.recordBoardCallback(b.id, bob, true);
      const good = await s.getBoardSubscription(b.id, bob);
      const other = await s.getBoardSubscription(b.id, bot);
      const gone = await s.deleteBoardSubscriptionsOf(b.id, [bob, 'nobody@n1']);
      return {
        failures: failed!.failureCount, grant: failed!.appGrantId, cleared: good!.failureCount ?? 0,
        other: [other!.appGrantId ?? null, other!.failureCount ?? 0], gone, left: (await s.listBoardSubscriptions(b.id)).length, none: await s.deleteBoardSubscriptionsOf(b.id, []),
      };
    }));
    expect(r).toEqual({ failures: 3, grant: 'g1', cleared: 0, other: [null, 0], gone: 1, left: 1, none: 0 });
  });
});
