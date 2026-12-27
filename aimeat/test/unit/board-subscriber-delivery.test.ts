/**
 * @file test/unit/board-subscriber-delivery.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whom a new board post is told to, on a real store and with real calls to an address on this
 *   machine (security review portion 32).
 *
 *   WHAT THIS PROVES.
 *   - A stored filter of a shape this node did not write, and an address that cannot be called, stop their
 *     own subscriber and nobody else.
 *   - The addresses of one account are called at most 600 times a minute, and another account's are called.
 *   - An address that fails ten times in a row is not called again until its holder subscribes again.
 *   - The callback of a deactivated account waits and starts again with the account.
 *   - A subscriber who may not read the post is not told of it: a post its readers have hidden, a board
 *     whose label hides it from an AI, a closed board without the permission to read it.
 *   - The row of an ended app and of a gone ecosystem app is deleted.
 *   - The permission to read closed boards is not asked of an agent that was here before the question.
 * @usage cd aimeat && pnpm exec vitest run test/unit/board-subscriber-delivery.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (F-ee6ca28349, F-1075ab1f88, F-f84abc7e2e, F-c54bcf2440, F-387fdb6ded,
 *     F-9c4ff74ac5, F-6e6b042596).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { BoardSubscriptionRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { deliverBoardPost } from '../../src/services/boards/internal/subscribers.js';
import { subscribeToBoard } from '../../src/services/boards/subscriptions.js';
import { boardPostsPage } from '../../src/services/boards-read/posts-page.js';
import { keepBoardReadersOnce } from '../../src/services/boards-read/read-scope.js';
import { boardTarget } from '../../src/services/classification/containers.js';
import { hideFromAiOnNode, HIDDEN_LABEL } from './classification-fixtures.js';

const N = 'node.test';
const id = (who: string) => `${who}@${N}`;
const NOW = () => new Date().toISOString();

let storage: SqliteStorage;
let config: AimeatConfig;
let server: Server;
let answer = 204;
const calls: Array<{ who: string; body: any }> = [];
const address = (who: string) => `http://127.0.0.1:${(server.address() as AddressInfo).port}/${who}`;
const called = (who: string) => calls.filter(c => c.who === who).length;

beforeAll(async () => {
  vi.stubEnv('AIMEAT_ALLOW_PRIVATE_EGRESS', 'true');
  config = { ...loadConfig().config, nodeId: N, baseUrl: 'https://node.test' } as AimeatConfig;
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => { raw += c.toString(); });
    req.on('end', () => { calls.push({ who: (req.url ?? '').slice(1), body: JSON.parse(raw) }); res.writeHead(answer).end(); });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
});
afterAll(async () => { vi.unstubAllEnvs(); server.closeAllConnections(); await new Promise(r => server.close(r)); });

beforeEach(async () => {
  storage = new SqliteStorage(':memory:');
  calls.length = 0;
  answer = 204;
  for (const name of ['alice', 'bob', 'carol', 'dave', 'erin']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: NOW() });
  await storage.createBoard({ id: 'open', name: 'open', visibility: 'public', ownerGaii: id('alice'), allowedGaiis: [], createdAt: NOW() });
  await storage.createBoard({ id: 'closed', name: 'closed', visibility: 'shared', ownerGaii: id('alice'), allowedGaiis: [id('bob'), `bot#${id('bob')}`], createdAt: NOW() });
});
afterEach(() => storage.close());

const follow = (gaii: string, fields: Partial<BoardSubscriptionRecord> = {}, boardId = 'open') =>
  storage.createBoardSubscription({ id: `s-${boardId}-${gaii}`, boardId, gaii, callbackUrl: address(gaii.split('@')[0]!.replace('#', '-')), createdAt: NOW(), ...fields });
let n = 0;
/** alice posts, and every delivery has ended when this answers. */
async function announce(boardId = 'open', fields: { hide?: boolean; tags?: string[] } = {}): Promise<string> {
  const post = { id: `p${++n}`, boardId, authorGaii: id('alice'), title: 'A notice', body: 'x', tags: fields.tags ?? [], reactions: {}, createdAt: NOW() };
  await storage.createPost(post);
  if (fields.hide) {
    for (const who of ['r1', 'r2', 'r3', 'r4', 'r5', 'r6']) {
      await storage.createFlag({ id: `f-${post.id}-${who}`, targetType: 'board_post', targetId: post.id, reason: 'spam', flaggedBy: id(who), status: 'active', createdAt: NOW() });
    }
  }
  await deliverBoardPost({ storage: storage as unknown as Storage, config }, boardId, { id: post.id, authorGaii: post.authorGaii, title: post.title, tags: post.tags });
  return post.id;
}
const agent = (gaii: string, scopes: string[], createdAt = NOW()) => storage.createAgent({
  name: gaii.split('#')[0], owner: gaii.split('#')[1]!.split('@')[0], gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
  defaultScopes: scopes, createdAt, lastSeen: createdAt,
} as never);

describe('a new board post is told to each subscriber on its own', () => {
  it('a filter of another shape and an address that cannot be called stop nobody else', async () => {
    await follow(id('bob'), { filters: { tags: { length: 1 }, categories: 7 } as never });
    await follow(id('carol'), { callbackUrl: 'http://127.0.0.1:1/closed' });
    await follow(id('dave'));
    const post = await announce();
    expect(calls.find(c => c.who === 'dave')?.body).toMatchObject({ event: 'board.new_post', board_id: 'open', post_id: post });
    // A filter that is no list is no filter.
    expect(called('bob')).toBe(1);
    expect((await storage.getBoardSubscription('open', id('carol')))!.failureCount).toBe(1);
  });

  it('the addresses of one account are called at most 600 times a minute, and another account\'s still are', async () => {
    // Twenty agents of erin, thirty-one posts: 620 calls without a bound.
    for (let i = 0; i < 20; i++) await follow(`a${i}#${id('erin')}`, { callbackUrl: address('erin-agents') });
    await follow(id('carol'));
    for (let i = 0; i < 31; i++) await announce();
    expect(called('erin-agents')).toBe(600);
    expect(called('carol')).toBe(31);
  }, 60_000);

  it('an address that fails ten times in a row is not called until its holder subscribes again', async () => {
    await follow(id('dave'));
    answer = 500;
    for (let i = 0; i < 12; i++) await announce();
    expect(called('dave')).toBe(10);
    answer = 204;
    const again = await subscribeToBoard({ storage: storage as unknown as Storage, config }, { gaii: id('dave'), roles: ['owner'], auth: { sub: 'dave', owner: 'dave', roles: ['owner'] } }, { boardId: 'open', callbackUrl: address('dave') });
    expect(again.ok).toBe(true);
    await announce();
    expect(called('dave')).toBe(11);
  });

  it('one good call sets the failures back', async () => {
    await follow(id('dave'), { failureCount: 9 });
    await announce();
    expect((await storage.getBoardSubscription('open', id('dave')))!.failureCount ?? 0).toBe(0);
    expect(called('dave')).toBe(1);
  });

  it('a deactivated account\'s address waits, and is called again when the account is back', async () => {
    await follow(id('bob'));
    await storage.updateOwner('bob', { disabledAt: NOW() } as never);
    await announce();
    expect(called('bob')).toBe(0);
    expect(await storage.getBoardSubscription('open', id('bob'))).not.toBeNull();
    await storage.updateOwner('bob', { disabledAt: null } as never);
    await announce();
    expect(called('bob')).toBe(1);
  });
});

describe('a new board post is told only to who may read it', () => {
  it('a post its readers have hidden is told to nobody, and the next one is', async () => {
    await follow(id('bob'));
    const hidden = await announce('open', { hide: true });
    const read = await boardPostsPage({ storage: storage as unknown as Storage, config }, { reader: id('bob'), viewer: id('bob'), auth: { sub: 'bob', owner: 'bob', roles: ['owner'] } }, 'open', {});
    expect('posts' in read && read.posts.some(p => p.id === hidden)).toBe(false);
    expect(called('bob')).toBe(0);
    await announce();
    expect(called('bob')).toBe(1);
  });

  it('a board whose label hides it from an AI is not told to an agent, and is to a person', async () => {
    const on = config.classificationMode;
    config.classificationMode = 'all';
    try {
      const bot = `bot#${id('bob')}`;
      await hideFromAiOnNode(storage as unknown as Storage, N);
      await agent(bot, ['social:read']);
      await follow(bot);
      await follow(id('carol'));
      await announce();
      expect([called('bot-bob'), called('carol')]).toEqual([1, 1]);
      const at = NOW();
      await storage.putContentLabel({
        ...boardTarget({ id: 'open', ownerGaii: id('alice') }), id: 'label-open', ownerGaii: null, label: HIDDEN_LABEL, source: 'human', locked: true,
        suggestion: null, justification: null, humanSaid: null, history: [], setBy: id('alice'), updatedAt: at,
      });
      await announce();
      expect([called('bot-bob'), called('carol')]).toEqual([1, 2]);
      expect(await storage.getBoardSubscription('open', bot)).not.toBeNull();
    } finally { config.classificationMode = on; }
  });

  it('an agent without the permission to read a closed board is not told of its posts, and keeps its row', async () => {
    const bot = `bot#${id('bob')}`;
    await keepBoardReadersOnce(storage as unknown as Storage, config);
    await agent(bot, ['memory:read'], new Date(Date.now() + 1000).toISOString());
    await follow(bot, {}, 'closed');
    await announce('closed');
    expect(called('bot-bob')).toBe(0);
    expect(await storage.getBoardSubscription('closed', bot)).not.toBeNull();
    await storage.updateAgent(bot, { defaultScopes: ['memory:read', 'social:read'] } as never);
    await announce('closed');
    expect(called('bot-bob')).toBe(1);
  });

  it('an agent that was here before the question goes on reading and being told', async () => {
    const bot = `bot#${id('bob')}`;
    await agent(bot, ['memory:read'], new Date(Date.now() - 86_400_000).toISOString());
    await keepBoardReadersOnce(storage as unknown as Storage, config, { existedBefore: NOW() });
    expect((await keepBoardReadersOnce(storage as unknown as Storage, config)).ran).toBe(false);
    await follow(bot, {}, 'closed');
    const post = await announce('closed');
    expect(called('bot-bob')).toBe(1);
    const read = await boardPostsPage({ storage: storage as unknown as Storage, config }, { reader: bot, viewer: bot, auth: { sub: bot, owner: 'bob', roles: ['agent'], scopes: ['memory:read'] } }, 'closed', {});
    expect('posts' in read && read.posts.map(p => p.id)).toEqual([post]);
  });

  it('the row of an app whose permissions ended and of an ecosystem app that is gone is deleted', async () => {
    const grant = { app: 'alice/notes.html', appName: 'notes', appOrigin: 'https://x.node.test', gaii: '', scopes: ['social:read', 'social:write'], refreshTokenHash: null, createdAt: NOW(), lastUsedAt: null };
    await storage.createAppGrant({ ...grant, grantId: 'g-ended', owner: 'bob', gaii: id('bob'), revoked: false } as never);
    await storage.createAppGrant({ ...grant, grantId: 'g-live', owner: 'carol', gaii: id('carol'), revoked: false } as never);
    await follow(id('bob'), { appGrantId: 'g-ended' });
    await follow(id('carol'), { appGrantId: 'g-live' });
    await follow(`eco:notes#${id('dave')}`, { callbackUrl: address('eco') });
    await storage.updateAppGrant('g-ended', { revoked: true });
    await announce();
    expect([called('bob'), called('carol'), called('eco')]).toEqual([0, 1, 0]);
    expect((await storage.listBoardSubscriptions('open')).map(s => s.gaii)).toEqual([id('carol')]);
  });
});
