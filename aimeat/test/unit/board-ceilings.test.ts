/**
 * @file test/unit/board-ceilings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many boards and callback addresses one account keeps, also when its requests arrive at
 *   the same moment, which board a page's {{board:name}} tag means, and which posts it shows (security
 *   review portion 32).
 *
 *   WHAT THIS PROVES.
 *   - One account keeps at most 500 boards, counted with its agents' boards. An operator is not counted.
 *   - Six public boards opened at once, or six private ones made public at once, stop at the node's
 *     number, and every board above it is as it was.
 *   - One account has at most 20 callback addresses on one board, and follows it without one after that.
 *   - A thread in which each reply answers the last one goes on for 200 posts.
 *   - The tag means the board with that id, else the node's own board with that name, never a stranger's
 *     while there is one; a post its readers have hidden is not on the page.
 * @usage cd aimeat && pnpm exec vitest run test/unit/board-ceilings.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (F-80bfd9c132, F-1236f8fbfc, F-f84abc7e2e, services/site/site-tags.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { BoardRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { BOARD_LIMITS, createBoard } from '../../src/services/boards/write.js';
import { setBoardVisibility } from '../../src/services/boards/visibility.js';
import { MAX_CALLBACKS_PER_ACCOUNT, subscribeToBoard } from '../../src/services/boards/subscriptions.js';
import { createBoardReply } from '../../src/services/boards/post.js';
import { THREAD_DEPTH_MAX } from '../../src/services/boards-read/posts-page.js';
import { resolveBoardTag } from '../../src/services/site/site-tags.js';

const N = 'node.test';
const ALICE = `alice@${N}`;
const NOW = () => new Date().toISOString();

let storage: SqliteStorage;
let deps: { storage: Storage; config: AimeatConfig };
const as = (gaii: string, roles = ['owner']) => ({ gaii, roles, auth: { sub: gaii, owner: gaii.split('@')[0]!.split('#').pop()!, roles, scopes: ['social:read', 'social:write'] } });
const put = (id: string, ownerGaii: string, fields: Partial<BoardRecord> = {}) =>
  storage.createBoard({ id, name: id, visibility: 'private', ownerGaii, allowedGaiis: [], createdAt: NOW(), ...fields });
const codes = (answers: Array<{ ok: boolean; code?: string }>) => answers.map(a => (a.ok ? 'ok' : a.code)).sort();

beforeEach(async () => {
  vi.stubEnv('AIMEAT_ALLOW_PRIVATE_EGRESS', 'true');
  storage = new SqliteStorage(':memory:');
  deps = { storage: storage as unknown as Storage, config: { ...loadConfig().config, nodeId: N, baseUrl: 'https://node.test', boardPublicPerOwnerMax: 3 } as AimeatConfig };
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: NOW() });
  await storage.createOwner({ name: 'olga', displayName: 'olga', publicKey: 'pk', roles: ['owner', 'operator'], createdAt: NOW() });
  await storage.createGHII({ ghii: `olga@${N}`, username: 'olga', nodeId: N, ownerName: 'olga', displayName: 'olga', verificationLevel: 0, totpEnabled: false, createdAt: NOW(), updatedAt: NOW() });
});
afterEach(() => { storage.close(); vi.unstubAllEnvs(); });

describe('how many boards one account keeps', () => {
  it('the 501st is refused, whichever of the account\'s identities asks, and an operator is not counted', async () => {
    for (let i = 0; i < BOARD_LIMITS.boardsPerAccount - 1; i++) await put(`b${i}`, i % 2 ? ALICE : `bot#${ALICE}`);
    const last = await createBoard(deps, as(ALICE), { name: 'the 500th', visibility: 'private' });
    expect(last.ok).toBe(true);
    expect(await createBoard(deps, as(`bot#${ALICE}`, ['agent']), { name: 'one more', visibility: 'private' })).toMatchObject({ ok: false, status: 403, code: 'BOARD_LIMIT' });
    expect(await storage.countBoardsOfAccount(ALICE)).toBe(BOARD_LIMITS.boardsPerAccount);
    if (last.ok) await storage.deleteBoard(last.board.id);
    expect((await createBoard(deps, as(ALICE), { name: 'room again', visibility: 'private' })).ok).toBe(true);
    expect((await createBoard(deps, as(ALICE, ['owner', 'operator']), { name: 'an operator\'s', visibility: 'private' })).ok).toBe(true);
  });

  it('public boards opened at the same moment stop at the node\'s number', async () => {
    const answers = await Promise.all(Array.from({ length: 6 }, (_, i) => createBoard(deps, as(ALICE), { name: `p${i}`, visibility: 'public' })));
    expect(codes(answers).filter(c => c !== 'ok' && c !== 'BOARD_QUOTA')).toEqual([]);
    const open = await storage.listBoards({ visibility: 'public' });
    expect(open.length).toBeLessThanOrEqual(3);
    expect(open.length).toBe(answers.filter(a => a.ok).length);
    for (let i = open.length; i < 3; i++) expect((await createBoard(deps, as(ALICE), { name: `after${i}`, visibility: 'public' })).ok).toBe(true);
    expect(await createBoard(deps, as(ALICE), { name: 'over', visibility: 'public' })).toMatchObject({ ok: false, code: 'BOARD_QUOTA' });
  });

  it('boards made public at the same moment stop there too, and a refused one keeps its level', async () => {
    const boards = await Promise.all(Array.from({ length: 6 }, (_, i) => put(`q${i}`, ALICE, { federate: true })));
    const answers = await Promise.all(boards.map(b => setBoardVisibility(deps, as(ALICE), b, { visibility: 'public' })));
    const levels = await Promise.all(boards.map(async b => (await storage.getBoard(b.id))!));
    expect(levels.filter(b => b.visibility === 'public').length).toBeLessThanOrEqual(3);
    expect(levels.map(b => b.visibility === 'public')).toEqual(answers.map(a => a.ok));
    expect(levels.every(b => b.federate === true)).toBe(true);
  });

  it('a change of the federation flag does not open a board that was closed after it was read', async () => {
    const read = await put('closing', ALICE, { visibility: 'public' });
    await setBoardVisibility(deps, as(ALICE), read, { visibility: 'private' });
    expect((await setBoardVisibility(deps, as(ALICE), read, { federate: true })).ok).toBe(true);
    expect(await storage.getBoard('closing')).toMatchObject({ visibility: 'private', federate: true });
  });
});

describe('callback addresses on one board', () => {
  it('one account has at most 20, follows without one after that, and another account is not held by it', async () => {
    await put('open', ALICE, { visibility: 'public' });
    const callbackUrl = 'http://127.0.0.1:9/x';
    for (let i = 0; i < MAX_CALLBACKS_PER_ACCOUNT; i++) {
      expect((await subscribeToBoard(deps, as(`a${i}#bob@${N}`, ['agent']), { boardId: 'open', callbackUrl })).ok).toBe(true);
    }
    expect(await subscribeToBoard(deps, as(`bob@${N}`), { boardId: 'open', callbackUrl })).toMatchObject({ ok: false, status: 409, code: 'CALLBACK_LIMIT' });
    expect((await subscribeToBoard(deps, as(`bob@${N}`), { boardId: 'open' })).ok).toBe(true);
    expect((await subscribeToBoard(deps, as(`carol@${N}`), { boardId: 'open', callbackUrl })).ok).toBe(true);
    expect((await storage.listBoardSubscriptions('open')).length).toBe(MAX_CALLBACKS_PER_ACCOUNT + 2);
  });
});

describe('a thread in which each reply answers the last one', () => {
  it('goes on for 200 posts, and the reply past that is told where to answer', async () => {
    await put('talks', ALICE, { visibility: 'public' });
    const link = (n: number) => storage.createPost({ id: `t${n}`, boardId: 'talks', authorGaii: ALICE, title: 't', body: 'x', tags: [], reactions: {}, createdAt: NOW(), ...(n > 1 ? { replyTo: `t${n - 1}` } : {}) });
    for (let n = 1; n < THREAD_DEPTH_MAX; n++) await link(n);
    const answer = (postId: string) => createBoardReply(deps, as(ALICE), { boardId: 'talks', postId, body: 'next', pipeline: 'test' });
    expect((await answer(`t${THREAD_DEPTH_MAX - 1}`)).ok).toBe(true);
    await link(THREAD_DEPTH_MAX);
    await link(THREAD_DEPTH_MAX + 1);
    expect(await answer(`t${THREAD_DEPTH_MAX + 1}`)).toMatchObject({ ok: false, status: 409, code: 'THREAD_DEPTH' });
    expect(await storage.listReplies('talks', `t${THREAD_DEPTH_MAX + 1}`)).toEqual([]);
    expect((await answer('t1')).ok).toBe(true);
  });
});

describe('the {{board:name}} tag', () => {
  const post = (boardId: string, title: string) => storage.createPost({ id: `${boardId}-${title}`, boardId, authorGaii: ALICE, title, body: 'x', tags: [], reactions: {}, createdAt: NOW() });
  const early = '2026-01-01T00:00:00.000Z';
  const late = '2026-06-01T00:00:00.000Z';

  it('means the node\'s own board of that name, whatever others have called theirs', async () => {
    await put('strangers', ALICE, { name: 'news', visibility: 'public', createdAt: early });
    await post('strangers', 'from-a-stranger');
    expect(await resolveBoardTag(deps, 'news')).toContain('from-a-stranger');
    await put('operators', `olga@${N}`, { name: 'news', visibility: 'public', createdAt: late });
    await post('operators', 'from-the-operator');
    expect(await resolveBoardTag(deps, 'news')).toContain('from-the-operator');
    await put('nodes', 'aimeat', { name: 'news', visibility: 'system', createdAt: late });
    await post('nodes', 'from-the-node');
    const html = await resolveBoardTag(deps, 'news');
    expect(html).toContain('from-the-node');
    expect(html).not.toContain('from-a-stranger');
    expect(await resolveBoardTag(deps, 'strangers')).toContain('from-a-stranger');
  });

  it('a private board of the name neither shows nor stands in the way', async () => {
    await put('closed', ALICE, { name: 'club', visibility: 'private', createdAt: early });
    await post('closed', 'for-the-keeper');
    expect(await resolveBoardTag(deps, 'club')).toBe('');
    expect(await resolveBoardTag(deps, 'closed')).toBe('');
    await put('clubs', ALICE, { name: 'club', visibility: 'public', createdAt: late });
    await post('clubs', 'for-everyone');
    expect(await resolveBoardTag(deps, 'club')).toContain('for-everyone');
  });

  it('a post its readers have hidden is not on the page', async () => {
    await put('talk', ALICE, { visibility: 'public' });
    await post('talk', 'kept');
    await post('talk', 'reported');
    expect(await resolveBoardTag(deps, 'talk')).toContain('reported');
    for (let i = 0; i < deps.config.autoHideThreshold; i++) {
      await storage.createFlag({ id: `f${i}`, targetType: 'board_post', targetId: 'talk-reported', reason: 'spam', flaggedBy: `r${i}@${N}`, status: 'active', createdAt: NOW() });
    }
    const html = await resolveBoardTag(deps, 'talk');
    expect(html).toContain('kept');
    expect(html).not.toContain('reported');
  });
});
