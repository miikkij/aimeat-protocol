/**
 * @file test/unit/connections-publish-caps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The limits of publishing through a connection, and what one delegation covers. A limit
 *   holds when posts are opened at the same moment; a provider's daily allowance is one number for the
 *   node's application on every channel and path; a delegated channel's limit counts the person together
 *   with their agents; a post that was refused gives its place back. A delegation for one post gives one
 *   post, and a thread or an article is an action of its own (security review portion 54, F-a7db238df5,
 *   F-4c7d06d215, F-2ba1283acc, F-3c58dd7f0e).
 *
 *   Real SQLite storage. The gate reaches no provider, so no network stand-in is needed.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connections-publish-caps.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { connectionNode, NODE, type ConnectionNode } from '../helpers/connection-fixture.js';
import { openOwnPublish, openPublish } from '../../src/services/connections/publish-gate.js';

const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
let node: ConnectionNode;
beforeEach(() => { node = connectionNode(); });

const delegated = (publisher: string, caption: string, over: Record<string, unknown> = {}, limit: number | null = null) =>
  openPublish(node.storage, {
    publisher, appId: 'campaign.html', action: 'publish-post', storageKey: '', caption, ...over,
  }, { sharedDailyLimit: limit });
const own = (publisher: string, connectionId: string, caption: string, limit: number | null) =>
  openOwnPublish(node.storage, { publisher, connectionId, storageKey: '', caption }, { sharedDailyLimit: limit });
const codeOf = (r: { ok: boolean; code?: string; attempt?: { status: string } }) => (r.ok ? r.attempt!.status : r.code);

describe('a limit per publisher on a shared channel', () => {
  const channel = async (count = 1) => {
    const conn = await node.connect({ provider: 'x', principal: ALICE, mode: 'shared' });
    return node.delegate(conn.id, { perUserLimit: { count, windowHours: 24 } });
  };

  it('holds when several posts are opened at the same moment', async () => {
    await channel(2);
    const all = await Promise.all(Array.from({ length: 8 }, (_, i) => delegated(BOB, `post ${i}`)));
    expect(all.filter(r => r.ok)).toHaveLength(2);
    expect(all.filter(r => !r.ok).every(r => codeOf(r) === 'USER_LIMIT_REACHED')).toBe(true);
    expect(await node.storage.listPublishAttempts({ publisher: BOB })).toHaveLength(2);
  });

  it('counts a person together with their agents, and another person on their own', async () => {
    await channel(2);
    expect(codeOf(await delegated(BOB, 'one'))).toBe('in_flight');
    expect(codeOf(await delegated(`helper#${BOB}`, 'two'))).toBe('in_flight');
    expect(codeOf(await delegated(`writer#${BOB}`, 'three'))).toBe('USER_LIMIT_REACHED');
    expect(codeOf(await delegated(BOB, 'four'))).toBe('USER_LIMIT_REACHED');
    expect(codeOf(await delegated(`carol@${NODE}`, 'one'))).toBe('in_flight');
  });

  it.each(['failed', 'rejected'] as const)('gives the place back when the post ended as %s', async (status) => {
    await channel(1);
    const first = await delegated(BOB, 'one');
    if (!first.ok) throw new Error(first.code);
    expect(codeOf(await delegated(BOB, 'two'))).toBe('USER_LIMIT_REACHED');
    await node.storage.updatePublishAttempt(first.attempt.id, { status, error: 'no' });
    expect(codeOf(await delegated(BOB, 'two'))).toBe('in_flight');
  });

  it('keeps the place of a post that may be public', async () => {
    await channel(1);
    const first = await delegated(BOB, 'one');
    if (!first.ok) throw new Error(first.code);
    await node.storage.updatePublishAttempt(first.attempt.id, { status: 'unconfirmed', error: 'lost' } as never);
    expect(codeOf(await delegated(BOB, 'two'))).toBe('USER_LIMIT_REACHED');
  });
});

describe('the daily allowance of a provider', () => {
  it('is one number for every channel of the node\'s application', async () => {
    const mine = await node.connect({ provider: 'youtube', principal: ALICE });
    const shared = await node.connect({ provider: 'youtube', principal: ALICE, mode: 'shared' });
    const bobs = await node.connect({ provider: 'youtube', principal: BOB });
    await node.delegate(shared.id);
    expect(codeOf(await own(ALICE, mine.id, 'one', 2))).toBe('in_flight');
    expect(codeOf(await delegated(`carol@${NODE}`, 'two', {}, 2))).toBe('in_flight');
    expect(codeOf(await own(BOB, bobs.id, 'three', 2))).toBe('queued');
    expect(codeOf(await delegated(BOB, 'four', {}, 2))).toBe('queued');
  });

  it('holds when posts to several channels are opened at the same moment', async () => {
    const conns = await Promise.all(Array.from({ length: 6 }, () => node.connect({ provider: 'youtube', principal: ALICE })));
    const all = await Promise.all(conns.map((c, i) => own(ALICE, c.id, `post ${i}`, 2)));
    expect(all.map(codeOf).sort()).toEqual(['in_flight', 'in_flight', 'queued', 'queued', 'queued', 'queued']);
  });

  it('lets a post that waited go out once there is room, and only once', async () => {
    const mine = await node.connect({ provider: 'youtube', principal: ALICE });
    const shared = await node.connect({ provider: 'youtube', principal: ALICE, mode: 'shared' });
    await node.delegate(shared.id);
    const first = await own(ALICE, mine.id, 'one', 1);
    if (!first.ok) throw new Error(first.code);
    expect(codeOf(await delegated(BOB, 'later', {}, 1))).toBe('queued');
    const early = await delegated(BOB, 'later', {}, 1);
    expect(early.ok && { status: early.attempt.status, replay: early.replay }).toEqual({ status: 'queued', replay: true });

    await node.storage.updatePublishAttempt(first.attempt.id, { status: 'failed', error: 'no' });
    const both = await Promise.all([delegated(BOB, 'later', {}, 1), delegated(BOB, 'later', {}, 1)]);
    expect(both.map(r => r.ok && r.replay).sort()).toEqual([false, true]);
    expect(both.map(codeOf)).toEqual(['in_flight', 'in_flight']);
  });

  it('is another number for an application of the person\'s own', async () => {
    const nodeApp = await node.connect({ provider: 'youtube', principal: ALICE });
    const ownApp = await node.connect({ provider: 'youtube', principal: ALICE, providerClientId: 'client-of-alice' });
    expect(codeOf(await own(ALICE, nodeApp.id, 'one', 1))).toBe('in_flight');
    expect(codeOf(await own(ALICE, ownApp.id, 'two', 1))).toBe('in_flight');
    expect(codeOf(await own(ALICE, ownApp.id, 'three', 1))).toBe('queued');
  });
});

describe('what one delegation covers', () => {
  const channel = async (over: Parameters<ConnectionNode['delegate']>[1] = {}) => {
    const conn = await node.connect({ provider: 'x', principal: ALICE, mode: 'shared' });
    await node.delegate(conn.id, over);
  };

  it.each([['thread', 'publish-thread'], ['article', 'publish-article']])('publish-post does not give a %s, and says what to ask for', async (format, action) => {
    await channel();
    const out = await delegated(BOB, 'one\n---\ntwo', { params: { format } });
    expect(out).toMatchObject({ ok: false, code: 'FORMAT_NOT_DELEGATED' });
    expect((out as { reason: string }).reason).toContain(action);
    expect(await node.storage.listPublishAttempts({ publisher: BOB })).toEqual([]);
  });

  it('gives the thread when the channel owner gave the action for it', async () => {
    await channel({ action: 'publish-thread' });
    const out = await delegated(BOB, 'one\n---\ntwo', { action: 'publish-thread' });
    expect(out).toMatchObject({ ok: true, params: { format: 'thread' } });
  });

  it('gives the format the channel owner fixed', async () => {
    await channel({ fixed: { format: 'thread' } });
    expect(await delegated(BOB, 'one\n---\ntwo')).toMatchObject({ ok: true, params: { format: 'thread' } });
  });

  it('gives a single post, with the owner\'s fixed values over the app\'s', async () => {
    await channel({ fixed: { visibility: 'public' } });
    expect(await delegated(BOB, 'one', { params: { visibility: 'private', alt: 'a' } }))
      .toMatchObject({ ok: true, params: { visibility: 'public', alt: 'a' } });
  });

  it('an action that publishes nothing publishes nothing', async () => {
    await channel({ action: 'read-metrics' });
    expect(await delegated(BOB, 'one', { action: 'read-metrics' })).toMatchObject({ ok: false, code: 'NOT_A_PUBLISH_ACTION' });
  });

  it('a person\'s own account still takes a thread', async () => {
    const conn = await node.connect({ provider: 'x', principal: ALICE });
    expect(await openOwnPublish(node.storage, {
      publisher: ALICE, connectionId: conn.id, storageKey: '', caption: 'one\n---\ntwo', params: { format: 'thread' },
    }, { sharedDailyLimit: null })).toMatchObject({ ok: true, params: { format: 'thread' } });
  });
});
