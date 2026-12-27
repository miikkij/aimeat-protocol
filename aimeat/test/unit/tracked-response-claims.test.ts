/**
 * @file test/unit/tracked-response-claims.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A reply contract (services/message/tracked-response.ts) acts on its record as it is stored now:
 *   its reply goes once, whoever evaluates it at the same moment, and never after a cancel that was
 *   stored before the send. One automatic reply per message that arrived is outside the send limit; the
 *   others count. The safety-net round gives every account its turn, and a new contract answers to the
 *   memory limits. On both storage providers; the send itself is a stand-in.
 * @usage cd aimeat && pnpm exec vitest run test/unit/tracked-response-claims.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 65, F-96bb79c1e7, F-9024ea54ee, F-17bac3aef5
 *     and coherence C3).
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { DirectMessageRecord } from '../../src/storage/interface.js';

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../../src/services/message/send.js', () => ({ sendDirectMessage: send }));
type Contracts = typeof import('../../src/services/message/tracked-response.js');
let one: Contracts;
/** The module loaded a second time: another process of the node, with a memory of its own. */
let two: Contracts;

requirePostgresWhenAsked('tracked-response-claims');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE, aiProvenance: false };

beforeAll(async () => {
  setThisNodeId(NODE);
  one = await import('../../src/services/message/tracked-response.js');
  vi.resetModules();
  two = await import('../../src/services/message/tracked-response.js');
}, 120_000);
beforeEach(() => { send.mockReset().mockImplementation(async () => ({ ok: true, message: { id: `sent-${randomUUID()}`, status: 'delivered' } })); });
const putBack: Array<() => void> = [];
afterEach(() => { for (const f of putBack.splice(0)) f(); });

describe.each(names)('%s', (which) => {
  const start = async (over: Partial<AimeatConfig> = {}) => {
    const s = storageOf(which);
    const p = await people(s);
    const ctx = { config: { ...config, ...over }, storage: s, peers: new Map() };
    const message = async (direction: 'inbound' | 'outbound' = 'inbound'): Promise<string> => {
      const id = randomUUID();
      await s.createDirectMessage({
        id, ownerGhii: p.aliceGhii, conversationId: `conv-${id}`, senderGhii: direction === 'inbound' ? p.bobGhii : p.aliceGhii,
        recipientGhii: direction === 'inbound' ? p.aliceGhii : p.bobGhii, body: 'It broke', status: 'delivered', direction,
        origin: 'local', originNodeId: NODE, createdAt: now(), deliveredAt: now(),
      } as DirectMessageRecord);
      return id;
    };
    const input = (messageId: string, key: string, mode: 'auto' | 'approve' = 'auto') => ({
      title: 'The bug', source: { kind: 'message' as const, messageId, conversationId: 'c', peerGhii: p.bobGhii, ownerGhii: p.aliceGhii, originNodeId: NODE },
      watch: { key, condition: { field: 'status', equals: 'done' } }, response: { channel: 'message.reply' as const, mode },
    });
    const write = (key: string, value: unknown, owner = p.aliceGhii) => s.setMemory({ key, ownerGaii: owner, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
    const read = (id: string) => one.getTrackedResponse(s, p.aliceGhii, id);
    /** A waiting contract whose condition holds and which nothing has evaluated since. */
    const due = async (mode: 'auto' | 'approve' = 'auto', messageId?: string) => {
      const key = `bug.${randomUUID()}`;
      const c = await one.createTrackedResponse(ctx, p.aliceGhii, input(messageId ?? await message(), key, mode));
      await write(key, { status: 'done' });
      return { id: c.id, key };
    };
    return { s, p, ctx, message, input, write, read, due };
  };
  const hold = (s: TestStorage, method: 'listAllMemory' | 'getMemory', match?: (a: unknown[]) => boolean) => {
    const h = holdFirst(s, method, 'after', match);
    putBack.push(h.restore);
    return h;
  };

  describe('the reply goes once', () => {
    it('two writes of the watched key close together', async () => {
      const t = await start();
      const { id, key } = await t.due();
      const list = hold(t.s, 'listAllMemory');
      const late = one.evaluateTrackedKey(t.ctx, key);
      await list.began;
      await one.evaluateTrackedKey(t.ctx, key);
      list.release();
      await late;
      expect(send).toHaveBeenCalledTimes(1);
      expect((await t.read(id))?.ledger.filter(e => e.event === 'replied')).toHaveLength(1);
    });

    it('two processes of the node at the same moment', async () => {
      const t = await start();
      const { id, key } = await t.due();
      const watched = hold(t.s, 'getMemory', a => a[1] === key);
      const first = one.evaluateTrackedKey(t.ctx, key);
      await watched.began;
      await two.evaluateTrackedKey(t.ctx, key);
      watched.release();
      await first;
      expect(send).toHaveBeenCalledTimes(1);
      expect((await t.read(id))?.state).toBe('replied');
    });

    it('in approve mode there is one draft, and it stays when another process made it first', async () => {
      const t = await start();
      const { id, key } = await t.due('approve');
      const watched = hold(t.s, 'getMemory', a => a[1] === key);
      const first = one.evaluateTrackedKey(t.ctx, key);
      await watched.began;
      await two.evaluateTrackedKey(t.ctx, key);
      watched.release();
      await first;
      const c = await t.read(id);
      expect(c?.state).toBe('awaiting-approval');
      expect(c?.ledger.filter(e => e.event === 'awaiting-approval')).toHaveLength(1);
      expect((await t.s.getMemory(t.p.aliceGhii, c!.delivery.draftKey!))?.value).toMatchObject({ body: 'Done — The bug. ' });
      expect(send).not.toHaveBeenCalled();
    });
  });

  describe('a cancel', () => {
    for (const mode of ['auto', 'approve'] as const) {
      it(`stored while an evaluation is under way (${mode}): nothing is sent or drafted, and it stays cancelled`, async () => {
        const t = await start();
        const { id, key } = await t.due(mode);
        const watched = hold(t.s, 'getMemory', a => a[1] === key);
        const run = one.evaluateTrackedKey(t.ctx, key);
        await watched.began;
        expect((await one.cancelTrackedResponse(t.s, t.p.aliceGhii, id))?.state).toBe('cancelled');
        watched.release();
        await run;
        expect(send).not.toHaveBeenCalled();
        expect((await t.read(id))?.state).toBe('cancelled');
        expect(await t.s.getMemory(t.p.aliceGhii, `tracked-response-draft.${id}.latest`)).toBeNull();
      });
    }

    it('stored while the reply is being sent: it stays cancelled, and the record says that the reply went', async () => {
      const t = await start();
      const { id, key } = await t.due();
      send.mockImplementation(async () => {
        await one.cancelTrackedResponse(t.s, t.p.aliceGhii, id);
        return { ok: true, message: { id: 'sent-1', status: 'delivered' } };
      });
      await one.evaluateTrackedKey(t.ctx, key);
      const c = await t.read(id);
      expect(c).toMatchObject({ state: 'cancelled', delivery: { sentMessageId: 'sent-1' } });
      expect(c?.ledger.map(e => e.event)).toEqual(['created', 'cancelled', 'replied']);
    });
  });

  it('an owner\'s own edit of the record while the reply is sent stays', async () => {
    const t = await start();
    const { id, key } = await t.due();
    send.mockImplementation(async () => {
      const rec = (await t.s.getMemory(t.p.aliceGhii, `tracked-response.${id}.latest`))!;
      await t.s.setMemory({ ...rec, value: { ...(rec.value as object), references: { ticket: 7 } }, version: rec.version + 1 });
      return { ok: true, message: { id: 'sent-1', status: 'delivered' } };
    });
    await one.evaluateTrackedKey(t.ctx, key);
    expect(await t.read(id)).toMatchObject({ state: 'replied', references: { ticket: 7 }, delivery: { sentMessageId: 'sent-1' } });
  });

  it('use kept: a refused send is tried again by the next round, five times at most', async () => {
    const t = await start();
    const { id, key } = await t.due();
    send.mockResolvedValue({ ok: false, code: 'BLOCKED' });
    for (let i = 0; i < 7; i++) await one.evaluateTrackedKey(t.ctx, key);
    expect(send).toHaveBeenCalledTimes(5);
    expect(await t.read(id)).toMatchObject({ state: 'error', tracking: { attempts: 5, lastError: 'BLOCKED' } });
  });

  describe('the send limit', () => {
    const marks = () => send.mock.calls.map(c => (c[1] as { sendLimit?: unknown }).sendLimit);
    it('one automatic reply per message that arrived is outside it, and more replies to the same message count', async () => {
      const t = await start();
      const [first, second] = [await t.message(), await t.message()];
      for (const messageId of [first, first, first, second]) await one.evaluateTrackedKey(t.ctx, (await t.due('auto', messageId)).key);
      expect(marks()).toEqual(['exempt', undefined, undefined, 'exempt']);
    });

    it('a reply to a message the owner sent counts', async () => {
      const t = await start();
      await one.evaluateTrackedKey(t.ctx, (await t.due('auto', await t.message('outbound'))).key);
      expect(marks()).toEqual([undefined]);
    });
  });

  describe('the safety-net round', () => {
    /** `n` waiting contracts of `owner` whose work is not done, first in key order. */
    const waiting = async (t: Awaited<ReturnType<typeof start>>, n: number) => {
      const messageId = await t.message();
      const sample = await one.createTrackedResponse(t.ctx, t.p.aliceGhii, t.input(messageId, 'bug.never'));
      const keys: string[] = [];
      for (let i = 0; i < n; i++) {
        const id = `0${randomUUID().slice(0, 8)}${String(i).padStart(3, '0')}`;
        keys.push(`bug.never.${id}`);
        await t.write(`tracked-response.${id}.latest`, { ...sample, id, watch: { ...sample.watch, key: keys[i] } });
      }
      return keys;
    };

    it('another account\'s contracts that wait do not keep a missed reply back', async () => {
      const t = await start();
      await waiting(t, 130);
      // Bob's contract: its work is done and no write told the node so.
      const b = await start();
      const { id } = await b.due();
      await b.s.setMemory({ ...(await b.s.getMemory(b.p.aliceGhii, `tracked-response.${id}.latest`))!, version: 9 });
      await one.reconcileTrackedResponses(b.ctx);
      expect((await b.read(id))?.state).toBe('replied');
    }, 60_000);

    it('every contract of an account with more than a round takes has its turn', async () => {
      const t = await start();
      const keys = await waiting(t, 130);
      for (const k of keys) await t.write(k, { status: 'done' });
      // One round looks at 100 at most. The accounts of the cases above share it.
      let rounds = 0;
      for (; send.mock.calls.length < 130 && rounds < 40; rounds++) expect((await one.reconcileTrackedResponses(t.ctx, rounds)).evaluated).toBeLessThanOrEqual(100);
      expect(send.mock.calls.filter(c => (c[1] as { senderGhii: string }).senderGhii === t.p.aliceGhii)).toHaveLength(130);
      expect(rounds).toBeGreaterThan(1);
    }, 60_000);
  });

  describe('the memory limits', () => {
    it('a new contract past the key limit or the value limit is refused and nothing is stored; one that exists is cancelled and fires', async () => {
      const t = await start();
      const [fires, stops] = [await t.due(), await t.due()];
      const full = { ...t.ctx, config: { ...config, memoryMaxKeysPerAgent: 1 } };
      const messageId = await t.message();
      const before = (await one.listTrackedResponses(t.s, t.p.aliceGhii)).length;
      await expect(one.createTrackedResponse(full, t.p.aliceGhii, t.input(messageId, 'bug.new'))).rejects.toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED' });
      const large = { ...t.input(messageId, 'bug.new'), title: 'x'.repeat(config.memoryMaxValueSizeKb * 1024) };
      await expect(one.createTrackedResponse(t.ctx, t.p.aliceGhii, large)).rejects.toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED' });
      expect(await one.listTrackedResponses(t.s, t.p.aliceGhii)).toHaveLength(before);

      expect((await one.cancelTrackedResponse(t.s, t.p.aliceGhii, stops.id))?.state).toBe('cancelled');
      await one.evaluateTrackedKey(full, fires.key);
      expect((await t.read(fires.id))?.state).toBe('replied');
    });
  });
});
