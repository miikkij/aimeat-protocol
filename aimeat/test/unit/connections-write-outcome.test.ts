/**
 * @file test/unit/connections-write-outcome.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the ledger says about a write to an outside provider whose answer was lost: a post,
 *   a thread that stopped half way, a calendar event and a mail. An outcome nobody confirmed is recorded
 *   as `unconfirmed`, is not sent again by itself, and is sent again when the caller asks. A write that
 *   never left the node, or that the provider refused, opens again as before (security review portion 54,
 *   F-cc1cb82e6e and F-be6475afa5).
 *
 *   Real SQLite storage and the real recipes; only the network and the name lookup are stand-ins.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connections-write-outcome.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectionNode, installUpstream, jsonAnswer, lostConnection, NODE, type ConnectionNode, type Upstream } from '../helpers/connection-fixture.js';
import type { ConnectionRecord } from '../../src/models/connection-schemas.js';
import { runOwnPublish } from '../../src/services/connections/publish-run.js';
import { writeRecorded } from '../../src/services/connections/write-history.js';
import { sendThroughMailbox } from '../../src/services/connections/send-mail.js';

vi.mock('node:dns/promises', async () => (await import('../helpers/connection-fixture.js')).fakeDns);

const ALICE = `alice@${NODE}`;
let node: ConnectionNode;
let up: Upstream;

beforeEach(() => { node = connectionNode(); up = installUpstream(); });
afterEach(() => { up.restore(); });

/** `retryUnconfirmed` is spread in, so the file also reads against code that did not have the field. */
const post = (conn: ConnectionRecord, caption: string, params: Record<string, unknown> = {}, again = false) =>
  runOwnPublish(node.ctx, {
    publisher: ALICE, connectionId: conn.id, storageKey: '', caption, params, ...(again ? { retryUnconfirmed: true } : {}),
  });

const history = async () => (await node.storage.listPublishAttempts({ publisher: ALICE })).map(a => a.status).sort();
const tweets = () => up.calls.filter(c => c.url.pathname === '/2/tweets');
let tweetId = 0;
const tweet = () => jsonAnswer({ data: { id: `19000000000000000${++tweetId}`, text: 'x' } }, 201);

describe('a post whose answer was lost', () => {
  it('is unconfirmed, is not posted again by itself, and is posted again when asked', async () => {
    const conn = await node.connect({ provider: 'x' });
    up.answer = () => { throw lostConnection('ECONNRESET'); };
    const first = await post(conn, 'hello');
    expect(first).toMatchObject({ ok: false, code: 'PUBLISH_UNCONFIRMED' });
    expect(await history()).toEqual(['unconfirmed']);

    up.answer = tweet;
    const repeat = await post(conn, 'hello');
    expect(repeat).toMatchObject({ ok: true, replay: true, attempt: { status: 'unconfirmed' } });
    expect(tweets()).toHaveLength(1);

    const again = await post(conn, 'hello', {}, true);
    expect(again).toMatchObject({ ok: true, replay: false, attempt: { status: 'done' } });
    expect(tweets()).toHaveLength(2);
    // Both stand in the history: the first one may be public too.
    expect(await history()).toEqual(['done', 'unconfirmed']);

    // The one that landed answers from now on, also with the word that asks again.
    expect(await post(conn, 'hello', {}, true)).toMatchObject({ ok: true, replay: true, attempt: { status: 'done' } });
    expect(tweets()).toHaveLength(2);
  });

  it('is unconfirmed when a gateway answered for the provider', async () => {
    const conn = await node.connect({ provider: 'x' });
    up.answer = () => new Response('gateway timeout', { status: 504 });
    expect(await post(conn, 'hello')).toMatchObject({ ok: false, code: 'PUBLISH_UNCONFIRMED' });
    expect(await post(conn, 'hello')).toMatchObject({ ok: true, replay: true });
    expect(tweets()).toHaveLength(1);
  });

  it('is sent once more by one of two callers who both ask', async () => {
    const conn = await node.connect({ provider: 'x' });
    up.answer = () => { throw lostConnection('ECONNRESET'); };
    await post(conn, 'hello');
    up.answer = tweet;
    const both = await Promise.all([post(conn, 'hello', {}, true), post(conn, 'hello', {}, true)]);
    expect(both.every(r => r.ok)).toBe(true);
    expect(tweets()).toHaveLength(2);
  });
});

describe('a post that did not go out opens again as before', () => {
  it('when no connection was made', async () => {
    const conn = await node.connect({ provider: 'x' });
    up.answer = () => { throw lostConnection('ECONNREFUSED'); };
    expect(await post(conn, 'hello')).toMatchObject({ ok: false, code: 'PUBLISH_FAILED' });
    expect(await history()).toEqual(['failed']);
    up.answer = tweet;
    expect(await post(conn, 'hello')).toMatchObject({ ok: true, replay: false, attempt: { status: 'done' } });
  });

  it('when the provider refused it', async () => {
    const conn = await node.connect({ provider: 'x' });
    up.answer = () => jsonAnswer({ detail: 'no' }, 403);
    expect(await post(conn, 'hello')).toMatchObject({ ok: false, code: 'REJECTED' });
    up.answer = tweet;
    expect(await post(conn, 'hello')).toMatchObject({ ok: true, replay: false, attempt: { status: 'done' } });
  });
});

describe('a thread that stopped half way', () => {
  const thread = { format: 'thread', parts: ['one', 'two', 'three'] };

  it('names the public part and is not started again by itself', async () => {
    const conn = await node.connect({ provider: 'x' }, {});
    up.answer = () => (tweets().length === 2 ? jsonAnswer({ detail: 'no' }, 403) : tweet());
    const first = await post(conn, 'a thread', thread);
    expect(first).toMatchObject({ ok: false, code: 'REJECTED' });
    expect((first as { url?: string }).url).toMatch(/^https:\/\/x\.com\/alice\/status\/\d+$/);
    const [row] = await node.storage.listPublishAttempts({ publisher: ALICE });
    expect(row).toMatchObject({ status: 'unconfirmed', externalRef: (first as { url?: string }).url });

    up.answer = tweet;
    expect(await post(conn, 'a thread', thread)).toMatchObject({ ok: true, replay: true, url: row!.externalRef });
    expect(tweets()).toHaveLength(2);
  });

  it('and one that was published whole is done', async () => {
    const conn = await node.connect({ provider: 'x' });
    up.answer = tweet;
    expect(await post(conn, 'a thread', thread)).toMatchObject({ ok: true, replay: false, attempt: { status: 'done' } });
    expect(tweets().map(c => (JSON.parse(c.body) as { text: string }).text)).toEqual(['one', 'two', 'three']);
  });
});

describe('a calendar event whose answer was lost', () => {
  const EVENT = { title: 'Dentist', start: '2026-12-30T10:00:00+02:00', end: '2026-12-30T10:30:00+02:00' };
  const calendar = () => node.connect({ provider: 'google-calendar-write', scopes: ['https://www.googleapis.com/auth/calendar.events.owned'] });
  const write = (conn: ConnectionRecord, over: Record<string, unknown> = {}) =>
    writeRecorded(node.ctx, ALICE, conn.id, 'event', { ...EVENT, ...over });
  const written = () => jsonAnswer({ id: 'ev1', htmlLink: 'https://calendar.google.com/event?eid=1' });

  it('is not written again by itself, and is written when asked', async () => {
    const conn = await calendar();
    up.answer = () => { throw lostConnection('ECONNRESET'); };
    expect(await write(conn)).toMatchObject({ ok: false, status: 502, code: 'WRITE_UNCONFIRMED' });

    up.answer = written;
    expect(await write(conn)).toMatchObject({ ok: false, status: 409, code: 'WRITE_UNCONFIRMED' });
    expect(up.calls).toHaveLength(1);

    expect(await write(conn, { retry_unconfirmed: true })).toMatchObject({ ok: true, repeated: false, link: 'https://calendar.google.com/event?eid=1' });
    expect(up.calls).toHaveLength(2);
    // The word is the node's own; the provider never sees it.
    expect(up.calls[1]!.body).not.toContain('retry_unconfirmed');
    expect(await write(conn)).toMatchObject({ ok: true, repeated: true });
  });

  it('and one that never left is written on the next try', async () => {
    const conn = await calendar();
    up.answer = () => { throw lostConnection('ECONNREFUSED'); };
    expect(await write(conn)).toMatchObject({ ok: false, status: 502 });
    up.answer = written;
    expect(await write(conn)).toMatchObject({ ok: true, repeated: false });
  });
});

describe('a mail whose answer was lost', () => {
  const send = async (code: string) => {
    const conn = await node.connect({ provider: 'google-mail-send' });
    up.answer = () => { throw lostConnection(code); };
    return sendThroughMailbox(node.ctx,
      { connectionId: conn.id, provider: 'google-mail-send', fromAddress: 'alice@example.com', accountAddress: 'alice@example.com' },
      { to: 'bob@example.com', subject: 's', html: '<p>h</p>', text: 'h' });
  };
  it('is not reported as one that never went', async () => {
    expect(await send('ECONNRESET')).toEqual({ ok: false, error: 'MAILBOX_UNCONFIRMED' });
  });
  it('and one that never left still is', async () => {
    expect(await send('ECONNREFUSED')).toEqual({ ok: false, error: 'MAILBOX_UNREACHABLE' });
  });
});
