/**
 * @file test/unit/closed-account-board.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The public board of a closed account, on a node with moderation.hide_closed_content on: an
 *   account that wrote there goes on reading it, without the closed account's own words, and finds it in
 *   its list of boards; a person who answered a post of the closed account reads their own reply. Signed
 *   out, and to an account that never wrote there, the board stays a missing one, and nobody writes on
 *   it. The real services, the real routes and, for the storage read, both providers.
 *
 *   FAIL FIRST, 2026-12-28: the tests named "red" in their comment failed on the code before the fix.
 * @usage cd aimeat && pnpm exec vitest run test/unit/closed-account-board.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/closed-account-board.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, B-3 and C-8).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { boardsRouter } from '../../src/routes/boards.js';
import { boardPostsPage } from '../../src/services/boards-read/posts-page.js';
import { createBoardPost, createBoardReply } from '../../src/services/boards/post.js';
import { registerCoreBoardTools } from '../../src/mcp/core-boards.js';
import { callerFromAuth } from '../../src/services/caller-context.js';

requirePostgresWhenAsked('closed-account-board');

const NODE = 'closed-board-node';
const AT = '2026-06-01T00:00:00.000Z';
const BOARD = 'board-1';
const ghii = (name: string): string => `${name}@${NODE}`;
const session = (name: string, scopes: string[] = ['*']) => ({ sub: name, owner: name, roles: ['owner'], scopes });
const agentOf = (name: string, scopes: string[]) => ({ sub: `helper#${ghii(name)}`, owner: name, roles: ['agent'], scopes });
const close = () => setWithheldState(['alice'], []);

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

const post = async (id: string, author: string, body: string, replyTo?: string): Promise<void> => {
  await storage.createPost({ id, boardId: BOARD, authorGaii: author, title: replyTo ? '' : body, body, tags: [], reactions: {}, ...(replyTo ? { replyTo } : {}), createdAt: AT } as never);
};

type Answer = { status: number; body: { data: Record<string, unknown> } };
const get = async (path: string, who?: string): Promise<Answer> => {
  const r = await fetch(`${base}/v1/boards${path}`, { headers: who ? { 'x-as': who } : {} });
  return { status: r.status, body: await r.json() as Answer['body'] };
};
const words = (a: Answer): string[] => (a.body.data.posts as Array<{ body: string }>).map(p => p.body).sort();
const listed = async (who?: string) => ((await get('', who)).body.data.boards as Array<Record<string, unknown>>).find(b => b.id === BOARD);

beforeEach(async () => {
  setThisNodeId(NODE);
  setWithheldState([], []);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.board.test', consentEnabled: true, hideClosedContent: true } as AimeatConfig;
  for (const name of ['alice', 'bob', 'carol', 'dave', 'erin']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: AT } as never);
    await storage.createGHII({
      ghii: ghii(name), username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT,
    } as never);
  }
  await storage.createBoard({
    id: BOARD, name: 'ALICE-NAME', description: 'ALICE-DESCRIPTION', visibility: 'public', ownerGaii: ghii('alice'), allowedGaiis: [], createdAt: AT,
    rules: { categories: ['ALICE-CATEGORY'] },
  } as never);
  await post('p-alice', ghii('alice'), 'alice asks');
  await post('p-bob', ghii('bob'), 'bob sells');
  await post('p-carol', `helper#${ghii('carol')}`, 'carol gives');
  await post('r-dave', ghii('dave'), 'dave answers', 'p-alice');
  await post('r-carol', ghii('carol'), 'carol answers', 'p-bob');
  await post('r-carol-2', ghii('carol'), 'carol answers dave', 'r-dave');

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.get('x-as');
    if (who) req.auth = (who.startsWith('agent:') ? agentOf(who.slice(6), ['memory:read']) : session(who)) as never;
    next();
  });
  app.use(boardsRouter(config, storage));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  setWithheldState([], []);
  await new Promise(r => server.close(r));
});

describe('the public board of a closed account', () => {
  it('is read by an account that wrote there, without the closed account\'s own words', async () => {
    expect(words(await get(`/${BOARD}/posts`))).toEqual(['alice asks', 'bob sells', 'carol gives']);
    close();
    // Red before the fix: 404 for each. dave wrote a reply only, and carol's agent wrote her post.
    for (const who of ['bob', 'carol', 'dave', 'agent:carol', 'agent:bob']) {
      const page = await get(`/${BOARD}/posts`, who);
      expect([who, page.status]).toEqual([who, 200]);
      expect(words(page)).toEqual(['bob sells', 'carol gives']);
    }
    expect((await get(`/${BOARD}/posts/p-bob`, 'bob')).status).toBe(200);
    const replies = await get(`/${BOARD}/posts/p-bob/replies`, 'bob');
    expect((replies.body.data.replies as Array<{ body: string }>).map(r => r.body)).toEqual(['carol answers']);
    expect((await get(`/${BOARD}/posts/p-alice`, 'bob')).status).toBe(404);
  });

  it('stays a missing one signed out and to an account that never wrote there', async () => {
    close();
    expect((await get(`/${BOARD}/posts`)).status).toBe(401);
    expect((await get(`/${BOARD}/posts`, 'erin')).status).toBe(404);
    expect((await get(`/${BOARD}/posts/p-bob`, 'erin')).status).toBe(404);
    expect((await get(`/${BOARD}/posts/p-bob/replies`, 'erin')).status).toBe(404);
  });

  it('is in the list of an account that wrote there with none of the closed account\'s words, and in no other', async () => {
    expect(await listed('erin')).toMatchObject({ name: 'ALICE-NAME' });
    close();
    // Red before the fix: not in the list.
    for (const who of ['bob', 'agent:bob']) {
      const board = await listed(who);
      expect(board).toMatchObject({ id: BOARD, name: BOARD, visibility: 'public' });
      expect(JSON.stringify(board)).not.toMatch(/ALICE|alice/);
    }
    expect(await listed('erin')).toBeUndefined();
    expect(await listed()).toBeUndefined();
  });

  it('takes no new post and no reply, as before', async () => {
    close();
    const caller = { gaii: ghii('bob'), roles: ['owner'], scopes: ['*'], auth: session('bob') } as never;
    const pipeline = 'test' as never;
    expect(await createBoardPost({ storage, config }, caller, { boardId: BOARD, title: 'x', body: 'x', pipeline } as never)).toMatchObject({ ok: false, status: 404 });
    expect(await createBoardReply({ storage, config }, caller, { boardId: BOARD, postId: 'p-carol', body: 'x', pipeline } as never)).toMatchObject({ ok: false, status: 404 });
  });

  it('is read by everybody again when the account opens', async () => {
    close();
    setWithheldState([], []);
    expect(words(await get(`/${BOARD}/posts`))).toEqual(['alice asks', 'bob sells', 'carol gives']);
    expect(await listed('erin')).toMatchObject({ name: 'ALICE-NAME', description: 'ALICE-DESCRIPTION' });
  });

  it('keeps a private board of the closed account out of this rule', async () => {
    await storage.updateBoardVisibility(BOARD, 'private');
    close();
    const page = await boardPostsPage({ storage, config }, { reader: ghii('bob'), viewer: ghii('bob'), auth: session('bob') }, BOARD, {});
    expect(page).toEqual({ missing: true });
  });
});

describe('a reply to a post of a closed account', () => {
  it('is read by the person who wrote it, with the post above shown as removed', async () => {
    const open = await get(`/${BOARD}/posts/r-dave`, 'dave');
    expect(open.body.data).toMatchObject({ body: 'dave answers', reply_to: 'p-alice' });
    expect(open.body.data).not.toHaveProperty('parent_removed');
    close();
    // Red before the fix: 404.
    const own = await get(`/${BOARD}/posts/r-dave`, 'dave');
    expect(own.status).toBe(200);
    expect(own.body.data).toMatchObject({ body: 'dave answers', parent_removed: true });
    expect(JSON.stringify(own.body)).not.toContain('alice asks');
    // The same reply through the list of replies, which is the read the MCP tool has.
    const listOf = await get(`/${BOARD}/posts/r-dave/replies`, 'dave');
    expect(listOf.body.data).toMatchObject({ post_id: 'r-dave', parent_removed: true, post: { id: 'r-dave', body: 'dave answers' }, replies: [] });
  });

  it('is read over MCP too, in full and in the short answer', async () => {
    const tools = new Map<string, (input: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>>();
    const register = (who: string) => registerCoreBoardTools({ registerTool: (name: string, _d: unknown, run: never) => tools.set(name, run) } as never,
      { storage, config, agentGaii: ghii(who) }, () => callerFromAuth(session(who) as never, NODE, storage));
    close();
    register('dave');
    for (const response_format of ['detailed', 'concise']) {
      // Red before the fix: "Post not found".
      const r = await tools.get('aimeat_board_read')!({ board_id: BOARD, post_id: 'r-dave', response_format });
      expect(JSON.parse(r.content[0]!.text)).toMatchObject({ post_id: 'r-dave', parent_removed: true, post: { body: 'dave answers' }, replies: [] });
    }
    register('erin');
    expect((await tools.get('aimeat_board_read')!({ board_id: BOARD, post_id: 'r-dave' })).isError).toBe(true);
  });

  it('is a missing one to everybody else', async () => {
    close();
    for (const who of ['bob', 'carol', 'erin']) {
      expect([who, (await get(`/${BOARD}/posts/r-dave`, who)).status]).toEqual([who, 404]);
      expect([who, (await get(`/${BOARD}/posts/r-dave/replies`, who)).status]).toEqual([who, 404]);
    }
    expect((await get(`/${BOARD}/posts/r-dave`)).status).toBe(401);
  });

  it('is read the same way on an open person\'s board', async () => {
    await storage.createBoard({ id: 'board-2', name: 'Bob', visibility: 'public', ownerGaii: ghii('bob'), allowedGaiis: [], createdAt: AT } as never);
    const on2 = (id: string, author: string, body: string, replyTo?: string) => storage.createPost({ id, boardId: 'board-2', authorGaii: ghii(author), title: '', body, tags: [], reactions: {}, ...(replyTo ? { replyTo } : {}), createdAt: AT } as never);
    await on2('q-alice', 'alice', 'alice again');
    await on2('s-dave', 'dave', 'dave again', 'q-alice');
    close();
    expect((await get('/board-2/posts/s-dave', 'dave')).body.data).toMatchObject({ body: 'dave again', parent_removed: true });
    expect((await get('/board-2/posts/s-dave', 'erin')).status).toBe(404);
    expect((await get('/board-2/posts/s-dave')).status).toBe(404);
  });
});

describe('which boards an account wrote on (storage)', () => {
  const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

  it.each(names)('answers the asked boards with a live post or reply of the person or of what acts for them (%s)', async (name) => {
    const s = storageOf(name);
    const tail = randomUUID().slice(0, 8);
    const id = (n: string) => `${n}-${tail}`;
    const person = (n: string) => `${n}${tail}@${NODE}`;
    const put = (board: string, author: string, over: Record<string, unknown> = {}) => s.createPost({
      id: randomUUID(), boardId: id(board), authorGaii: author, title: 't', body: 'b', tags: [], reactions: {}, createdAt: AT, ...over,
    } as never);
    for (const b of ['own', 'agent', 'other', 'gone', 'unasked']) {
      await s.createBoard({ id: id(b), name: b, visibility: 'public', ownerGaii: person('alice'), allowedGaiis: [], createdAt: AT } as never);
    }
    await put('own', person('bob'));
    await put('own', person('bob'));
    await put('agent', `helper#${person('bob')}`);
    await put('other', person('xbob'));
    await put('gone', person('bob'), { ttlExpiresAt: '2026-01-01T00:00:00.000Z' });
    await put('unasked', person('bob'));
    const asked = ['own', 'agent', 'other', 'gone'].map(id);
    expect((await s.boardsWithPostsOf(person('bob'), asked)).sort()).toEqual([id('agent'), id('own')]);
    expect(await s.boardsWithPostsOf(person('bob'), [])).toEqual([]);
  });
});
