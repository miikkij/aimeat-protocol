/**
 * @file test/unit/boards-same-moment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Board changes that arrive at the same moment, on both providers (security review portion
 *   32): the callback limit of one account, a reply written while its post is deleted, a board closed
 *   while its publication is taken back, and a follower who subscribes again while a post goes out.
 *   A run without DATABASE_URL checks SQLite only.
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/boards-same-moment.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { BoardRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createBoardReply, deleteBoardPost } from '../../src/services/boards/post.js';
import { deliverBoardPost } from '../../src/services/boards/internal/subscribers.js';
import { MAX_CALLBACKS_PER_ACCOUNT, subscribeToBoard } from '../../src/services/boards/subscriptions.js';
import { setBoardVisibility } from '../../src/services/boards/visibility.js';

requirePostgresWhenAsked('boards-same-moment');

const N = 'node.test';
const PG_URL = process.env.DATABASE_URL ?? '';
const SQLITE_PATH = `./test/.boards-same-moment-${process.pid}.db`;
const NOW = () => new Date().toISOString();
const open: Storage[] = [];

const as = (gaii: string, roles = ['owner']) => ({
  gaii, roles, auth: { sub: gaii, owner: gaii.split('@')[0]!.split('#').pop()!, roles, scopes: ['social:read', 'social:write'] },
});

/** The store as one request sees it, with another request's work placed inside its call of `method`. */
function storeWith(storage: Storage, method: 'createReply' | 'listBoards', around: (call: () => Promise<unknown>) => Promise<unknown>): Storage {
  return new Proxy(storage, {
    get(target, prop) {
      const value = Reflect.get(target, prop) as unknown;
      if (typeof value !== 'function') return value;
      const bound = (value as (...a: unknown[]) => Promise<unknown>).bind(target);
      return prop === method ? (...args: unknown[]) => around(() => bound(...args)) : bound;
    },
  });
}

for (const provider of ['sqlite', ...(PG_URL ? ['postgres-kysely'] : [])]) {
  describe(`boards at the same moment (${provider})`, () => {
    const run = randomUUID().replace(/-/g, '').slice(0, 8);
    const who = (name: string) => `${name}${run}@${N}`;
    const boards: string[] = [];
    let storage: Storage;
    let config: AimeatConfig;
    const put = (id: string, fields: Partial<BoardRecord> = {}) => {
      boards.push(`${id}-${run}`);
      return storage.createBoard({ id: `${id}-${run}`, name: id, visibility: 'public', ownerGaii: who('alice'), allowedGaiis: [], createdAt: NOW(), ...fields });
    };
    const notice = (boardId: string, id: string) => storage.createPost({
      id: `${id}-${run}`, boardId, authorGaii: who('alice'), title: 'A notice', body: 'x', tags: [], reactions: {}, createdAt: NOW(),
    });

    beforeAll(async () => {
      vi.stubEnv('AIMEAT_ALLOW_PRIVATE_EGRESS', 'true');
      storage = await createStorage(provider === 'sqlite' ? { provider: 'sqlite', sqlitePath: SQLITE_PATH } : { provider: 'postgres-kysely', dbUrl: PG_URL });
      open.push(storage);
      config = { ...loadConfig().config, nodeId: N, baseUrl: 'https://node.test', boardPublicPerOwnerMax: 3 } as AimeatConfig;
    }, 60_000);
    afterAll(async () => { for (const id of boards) await storage.deleteBoard(id); });

    it('one account has at most 20 callback addresses on a board, also when its agents subscribe at once', async () => {
      const board = await put('calls');
      const answers = await Promise.all(Array.from({ length: 30 }, (_, i) =>
        subscribeToBoard({ storage, config }, as(`a${i}#${who('bob')}`, ['agent']), { boardId: board.id, callbackUrl: 'http://127.0.0.1:9/x' })));
      expect(answers.every(a => a.ok || a.code === 'CALLBACK_LIMIT')).toBe(true);
      expect((await storage.listBoardSubscriptions(board.id)).filter(s => s.callbackUrl).length).toBeLessThanOrEqual(MAX_CALLBACKS_PER_ACCOUNT);
    });

    it('a reply written while its post is deleted does not stay behind', async () => {
      const board = await put('thread');
      const post = await notice(board.id, 'gone');
      // The delete lands after the reply was admitted and before it is stored: the time a moderation
      // hook takes to answer.
      const beside = storeWith(storage, 'createReply', async call => {
        expect((await deleteBoardPost({ storage, config }, as(who('alice')), { boardId: board.id, postId: post.id })).ok).toBe(true);
        return call();
      });
      const answer = await createBoardReply({ storage: beside, config }, as(who('bob')), { boardId: board.id, postId: post.id, body: 'an answer', pipeline: 'test' });
      expect(answer).toMatchObject({ ok: false, status: 404 });
      expect(await storage.getPost(board.id, post.id)).toBeNull();
      expect((await storage.listReplies(board.id, post.id)).map(p => p.title)).toEqual([]);
    });

    it('replies and the delete of their post at the same moment leave no reply behind', async () => {
      const board = await put('race');
      for (let round = 0; round < 8; round++) {
        const post = await notice(board.id, `race${round}`);
        const reply = (by: string) => createBoardReply({ storage, config }, as(who(by)), { boardId: board.id, postId: post.id, body: 'an answer', pipeline: 'test' });
        const first = await reply('bob');
        await Promise.all([reply('carol'), reply('dave'), deleteBoardPost({ storage, config }, as(who('alice')), { boardId: board.id, postId: post.id }), reply('erin'),
          ...(first.ok ? [createBoardReply({ storage, config }, as(who('frank')), { boardId: board.id, postId: first.reply.id, body: 'an answer to it', pipeline: 'test' })] : [])]);
        for (const above of [post.id, ...(first.ok ? [first.reply.id] : [])]) expect(await storage.listReplies(board.id, above)).toEqual([]);
        expect(await storage.getPost(board.id, post.id)).toBeNull();
      }
    });

    it('an erased author takes the replies under their posts, and an answer elsewhere stays', async () => {
      const board = await put('erased');
      const post = (id: string, by: string, replyTo?: string) => storage.createPost({
        id: `${id}-${run}`, boardId: board.id, authorGaii: who(by), title: replyTo ? 'Re: Greta moves' : 'Greta moves', body: 'x', tags: [], reactions: {}, createdAt: NOW(), ...(replyTo ? { replyTo: `${replyTo}-${run}` } : {}),
      });
      await storage.createOwner({ name: `greta${run}`, displayName: 'Greta', publicKey: 'pk', roles: ['owner'], createdAt: NOW() });
      await storage.createGHII({ ghii: who('greta'), username: `greta${run}`, nodeId: N, ownerName: `greta${run}`, displayName: 'Greta', verificationLevel: 0, totpEnabled: false, createdAt: NOW(), updatedAt: NOW() });
      await post('hers', 'greta'); await post('answer', 'bob', 'hers'); await post('deeper', 'carol', 'answer');
      await post('other', 'dave'); await post('stays', 'bob', 'other');
      await storage.deleteOwner(`greta${run}`);
      const left = await Promise.all(['hers', 'answer', 'deeper', 'other', 'stays'].map(async id => !!(await storage.getPost(board.id, `${id}-${run}`))));
      expect(left).toEqual([false, false, false, true, true]);
    });

    it('a board its keeper closes stays closed when a publication over the limit is taken back', async () => {
      // An account of its own, so the boards of the other cases are not in its count.
      const hana = who('hana');
      const read = await put('closing', { visibility: 'shared', allowedGaiis: [who('bob')], ownerGaii: hana });
      for (const id of ['held1', 'held2']) await put(id, { ownerGaii: hana });
      let counts = 0;
      // Beside the second count: another board of the account opens, and the keeper closes this one.
      const beside = storeWith(storage, 'listBoards', async call => {
        if (counts++ !== 1) return call();
        await put('beside', { ownerGaii: hana });
        const rows = await call();
        expect((await setBoardVisibility({ storage, config }, as(hana), read, { visibility: 'private' })).ok).toBe(true);
        return rows;
      });
      const published = await setBoardVisibility({ storage: beside, config }, as(hana), read, { visibility: 'public' });
      expect(published).toMatchObject({ ok: false, code: 'BOARD_QUOTA' });
      expect((await storage.getBoard(read.id))!.visibility).toBe('private');
    });

    it('a follower who subscribes again while a post goes out keeps the subscription', async () => {
      const board = await put('follow');
      for (const name of ['carol', 'dave', 'erin', 'frank', 'bob']) {
        await storage.createBoardSubscription({ id: `s-${name}-${run}`, boardId: board.id, gaii: who(name), appGrantId: `ended-${run}`, createdAt: NOW() });
      }
      const post = await notice(board.id, 'news');
      const [, again] = await Promise.all([
        deliverBoardPost({ storage, config }, board.id, { id: post.id, authorGaii: post.authorGaii, title: post.title, tags: [] }),
        subscribeToBoard({ storage, config }, as(who('bob')), { boardId: board.id }),
      ]);
      expect(again.ok).toBe(true);
      expect((await storage.getBoardSubscription(board.id, who('bob')))?.id).toBe(again.ok ? again.subscription.id : '');
    });
  });
}

afterAll(async () => {
  for (const s of open) await (s as unknown as { close?: () => void | Promise<void> }).close?.();
  vi.unstubAllEnvs();
  for (const suffix of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + suffix)) rmSync(SQLITE_PATH + suffix, { force: true });
});
