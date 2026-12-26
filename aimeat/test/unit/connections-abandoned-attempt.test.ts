/**
 * @file test/unit/connections-abandoned-attempt.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A post or a recorded write that stayed `in_flight` for an hour: the node stopped while it
 *   was sending, so nobody knows whether it arrived. It becomes `unconfirmed`, on the next request for the
 *   same thing and in the round that runs by itself, and goes out again only when the caller asks for that.
 *   A younger one is left alone (security review, decisions of portions 53 and 54; Jouni, 2026-12-25).
 *
 *   Real SQLite storage and the real recipes; only the network, the name lookup and the clock are stand-ins.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/connections-abandoned-attempt.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectionNode, installUpstream, jsonAnswer, NODE, type ConnectionNode, type Upstream } from '../helpers/connection-fixture.js';
import { openOwnPublish } from '../../src/services/connections/publish-gate.js';
import { runOwnPublish } from '../../src/services/connections/publish-run.js';
import { settleAbandonedAttempts } from '../../src/services/connections/internal/abandoned-attempts.js';

vi.mock('node:dns/promises', async () => (await import('../helpers/connection-fixture.js')).fakeDns);

const ALICE = `alice@${NODE}`;
let node: ConnectionNode;
let up: Upstream;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
  node = connectionNode();
  let n = 0;
  up = installUpstream(() => jsonAnswer({ data: { id: `19000000000000001${++n}`, text: 'x' } }, 201));
});
afterEach(() => { up.restore(); vi.useRealTimers(); });

const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);
const post = (connectionId: string, again = false) => runOwnPublish(node.ctx, {
  publisher: ALICE, connectionId, storageKey: '', caption: 'hello', params: {}, ...(again ? { retryUnconfirmed: true } : {}),
});
/** A post the node was sending when it stopped: the row is open and nobody finishes it. */
async function stoppedInTheMiddle(): Promise<{ connectionId: string; attemptId: string }> {
  const conn = await node.connect({ provider: 'x' });
  const opened = await openOwnPublish(node.storage, { publisher: ALICE, connectionId: conn.id, storageKey: '', caption: 'hello' }, { sharedDailyLimit: null });
  if (!opened.ok) throw new Error(opened.code);
  expect(opened.attempt.status).toBe('in_flight');
  return { connectionId: conn.id, attemptId: opened.attempt.id };
}

describe('an attempt that stayed in flight for an hour', () => {
  it('is unconfirmed at the next request, and is not sent again by it', async () => {
    const { connectionId, attemptId } = await stoppedInTheMiddle();
    const openedAt = (await node.storage.getPublishAttempt(attemptId))!.createdAt;
    later(61);
    const repeat = await post(connectionId);
    expect(repeat).toMatchObject({ ok: true, replay: true, attempt: { id: attemptId, status: 'unconfirmed' } });
    expect(up.calls).toHaveLength(0);
    const row = (await node.storage.getPublishAttempt(attemptId))!;
    expect(row).toMatchObject({ status: 'unconfirmed', createdAt: openedAt });
    expect(row.error).toContain('may have arrived');
  });

  it('goes out when the caller asks for it, once under two calls at the same moment', async () => {
    const { connectionId, attemptId } = await stoppedInTheMiddle();
    later(61);
    const both = await Promise.all([post(connectionId, true), post(connectionId, true)]);
    expect(both.map(r => r.ok && r.replay).sort()).toEqual([false, true]);
    expect(up.calls.filter(c => c.url.pathname === '/2/tweets')).toHaveLength(1);
    // The first one stays in the history: it may be public too.
    expect((await node.storage.getPublishAttempt(attemptId))!.status).toBe('unconfirmed');
  });

  it('is settled by the round that runs by itself, and a younger one is left alone', async () => {
    const old = await stoppedInTheMiddle();
    later(61);
    const young = await stoppedInTheMiddle();
    expect(await settleAbandonedAttempts(node.storage)).toBe(1);
    expect((await node.storage.getPublishAttempt(old.attemptId))!.status).toBe('unconfirmed');
    expect((await node.storage.getPublishAttempt(young.attemptId))!.status).toBe('in_flight');
  });
});

describe('a younger attempt', () => {
  it('answers that it is in flight, also to a caller who asks to send again', async () => {
    const { connectionId, attemptId } = await stoppedInTheMiddle();
    later(59);
    expect(await post(connectionId, true)).toMatchObject({ ok: true, replay: true, attempt: { id: attemptId, status: 'in_flight' } });
    expect(up.calls).toHaveLength(0);
  });
});
