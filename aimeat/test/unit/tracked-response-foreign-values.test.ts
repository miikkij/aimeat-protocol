/**
 * @file test/unit/tracked-response-foreign-values.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A reply contract is an ordinary memory record, so its value holds whatever its writer
 *   stored. A record that does not have the form of a contract is no contract, or reads with the
 *   missing parts empty, and the contracts of the other accounts are handled. A reply made from a
 *   template has the length of a message at most. The create request takes each field in its own type
 *   and size.
 * @usage cd aimeat && pnpm exec vitest run test/unit/tracked-response-foreign-values.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-1 and V3-2).
 */
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { twoProviders, people, now, NODE } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { DirectMessageRecord } from '../../src/storage/interface.js';

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../../src/services/message/send.js', () => ({ sendDirectMessage: send }));
import * as contracts from '../../src/services/message/tracked-response.js';
import { isTracked, rebuildTrackRegistry } from '../../src/services/message/track-registry.js';
import { trackedResponsesRouter } from '../../src/routes/tracked-responses.js';
import { cpuNow } from '../helpers/cpu-time.js';

/** The most characters a message takes (models/message-schemas.ts). */
const MESSAGE_LIMIT = 200_000;
const { storageOf } = twoProviders(['sqlite']);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE, aiProvenance: false };

beforeAll(() => { setThisNodeId(NODE); });
beforeEach(() => { send.mockReset().mockImplementation(async () => ({ ok: true, message: { id: `sent-${randomUUID()}`, status: 'delivered' } })); });

const start = async () => {
  const s = storageOf('sqlite');
  const p = await people(s);
  const ctx = { config, storage: s, peers: new Map() };
  const id = randomUUID();
  await s.createDirectMessage({
    id, ownerGhii: p.aliceGhii, conversationId: `conv-${id}`, senderGhii: p.bobGhii, recipientGhii: p.aliceGhii,
    body: 'It broke', status: 'delivered', direction: 'inbound', origin: 'local', originNodeId: NODE, createdAt: now(), deliveredAt: now(),
  } as DirectMessageRecord);
  const write = (key: string, value: unknown, owner = p.aliceGhii) => s.setMemory({ key, ownerGaii: owner, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
  const contract = (over: Record<string, unknown> = {}, title = 'The bug') => ({
    title, source: { kind: 'message' as const, messageId: id, conversationId: 'c', peerGhii: p.bobGhii, ownerGhii: p.aliceGhii, originNodeId: NODE, preview: 'It broke' },
    watch: { key: `bug.${randomUUID()}`, condition: { field: 'status', equals: 'done' } },
    response: { channel: 'message.reply' as const, mode: 'auto' as const, ...over },
  });
  return { s, p, ctx, write, contract };
};

/** Contracts of another account whose parts are missing or of another type. */
const BAD: Array<[string, (key: string) => unknown]> = [
  ['an error state without tracking', key => ({ type: 'tracked-response', state: 'error', watch: { key } })],
  ['a sent state without delivery', key => ({ type: 'tracked-response', state: 'sent', watch: { key } })],
  ['parts of other types', key => ({ type: 'tracked-response', id: 5, state: 'watching', title: {}, source: 'x', watch: { key, condition: 7 }, response: null, tracking: [], delivery: 'x', ledger: { a: 1 }, createdAt: 9 })],
  ['a state that is no word', key => ({ type: 'tracked-response', state: { toString: 1 }, watch: { key } })],
];

describe('a contract of one account that does not fit', () => {
  it.each(BAD)('%s: the round and the write of the watched key still answer the other account', async (_name, bad) => {
    const t = await start();
    const c = await contracts.createTrackedResponse(t.ctx, t.p.aliceGhii, t.contract());
    await t.write(`tracked-response.bad${randomUUID()}.latest`, bad(c.watch.key), t.p.bobGhii);
    await t.write(c.watch.key, { status: 'done' });
    await contracts.evaluateTrackedKey(t.ctx, c.watch.key);
    expect((await contracts.getTrackedResponse(t.s, t.p.aliceGhii, c.id))?.state).toBe('replied');

    const second = await contracts.createTrackedResponse(t.ctx, t.p.aliceGhii, t.contract());
    await t.write(second.watch.key, { status: 'done' });
    await contracts.reconcileTrackedResponses(t.ctx, 0);
    expect((await contracts.getTrackedResponse(t.s, t.p.aliceGhii, second.id))?.state).toBe('replied');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('the account itself lists its contracts, and the one that does not fit is still stored as it was', async () => {
    const t = await start();
    const c = await contracts.createTrackedResponse(t.ctx, t.p.aliceGhii, t.contract());
    const key = `tracked-response.bad${randomUUID()}.latest`;
    const bad = { type: 'tracked-response', state: 'watching', createdAt: 9, watch: 4, extra: { keep: 'me' } };
    await t.write(key, bad);
    const list = await contracts.listTrackedResponses(t.s, t.p.aliceGhii);
    expect(list.map(x => x.id)).toContain(c.id);
    await contracts.reconcileTrackedResponses(t.ctx, 0);
    expect((await t.s.getMemory(t.p.aliceGhii, key))?.value).toEqual(bad);
  });

  it('a contract without a condition never fires, and one of another type is not found', async () => {
    const t = await start();
    const key = `bug.${randomUUID()}`;
    await t.write(`tracked-response.none.latest`, { ...t.contract(), type: 'tracked-response', id: 'none', state: 'watching', watch: { key } });
    await t.write(`tracked-response.other.latest`, 'a note');
    await t.write(key, { status: 'done' });
    await contracts.evaluateTrackedKey(t.ctx, key);
    expect(send).not.toHaveBeenCalled();
    expect(await contracts.getTrackedResponse(t.s, t.p.aliceGhii, 'other')).toBeNull();
  });

  it('the registry of watched keys takes only the keys of contracts that can fire', async () => {
    const t = await start();
    const key = `bug.${randomUUID()}`;
    await t.write('tracked-response.x1.latest', { type: 'tracked-response', state: 'nonsense', watch: { key } });
    await t.write('tracked-response.x2.latest', { type: 'tracked-response', state: 'watching', watch: { key: `${key}.good` } });
    await rebuildTrackRegistry(t.s);
    expect(isTracked(key)).toBe(false);
    expect(isTracked(`${key}.good`)).toBe(true);
  });

  it('a cancel keeps every field the owner stored, a longer title and fields of a newer version among them', async () => {
    const t = await start();
    const c = await contracts.createTrackedResponse(t.ctx, t.p.aliceGhii, t.contract());
    const key = `tracked-response.${c.id}.latest`;
    const title = '我能吞下玻璃而不傷身體 '.repeat(200);
    await t.write(key, { ...c, title, later: { a: 1 }, source: { ...c.source, later: 2 } });
    expect((await contracts.cancelTrackedResponse(t.s, t.p.aliceGhii, c.id))?.state).toBe('cancelled');
    expect((await t.s.getMemory(t.p.aliceGhii, key))?.value).toMatchObject({ state: 'cancelled', title, later: { a: 1 }, source: { later: 2 } });
  });
});

describe('the reply a template makes', () => {
  for (const mode of ['auto', 'approve'] as const) {
    it(`has at most the length of a message (${mode}), and the ledger says that it was cut`, async () => {
      const t = await start();
      const c = await contracts.createTrackedResponse(t.ctx, t.p.aliceGhii, t.contract({ mode, inject: { field: 'note' } }));
      const key = `tracked-response.${c.id}.latest`;
      await t.write(key, { ...c, response: { channel: 'message.reply', mode, template: '{{result}}'.repeat(10_000), inject: { field: 'note' } } });
      await t.write(c.watch.key, { status: 'done', note: '💚'.repeat(5_000) });
      const began = cpuNow();
      await contracts.evaluateTrackedKey(t.ctx, c.watch.key);
      expect(cpuNow() - began).toBeLessThan(1000);
      const after = await contracts.getTrackedResponse(t.s, t.p.aliceGhii, c.id);
      const body = mode === 'auto' ? send.mock.calls[0]![1].body as string
        : ((await t.s.getMemory(t.p.aliceGhii, after!.delivery.draftKey!))!.value as { body: string }).body;
      expect(body.length).toBeGreaterThan(MESSAGE_LIMIT - 10);
      expect(body.length).toBeLessThanOrEqual(MESSAGE_LIMIT);
      expect(after!.ledger.map(e => e.event)).toContain('reply-cut');
    }, 30_000);
  }

  it('fills each placeholder as before, in any script, and a `{{…}}` inside a value stays text', async () => {
    const t = await start();
    const c = await contracts.createTrackedResponse(t.ctx, t.p.aliceGhii, t.contract(
      { template: '{{title}} | {{result}} | {{sourcePreview}} | {{result}} | {{other}}', inject: { field: 'note' } }, 'خطأ 👩‍💻'));
    await t.write(c.watch.key, { status: 'done', note: '$& 我能 {{x}}' });
    await contracts.evaluateTrackedKey(t.ctx, c.watch.key);
    expect(send.mock.calls[0]![1].body).toBe('خطأ 👩‍💻 | $& 我能 {{x}} | It broke | $& 我能 {{x}} | {{other}}');
    expect((await contracts.getTrackedResponse(t.s, t.p.aliceGhii, c.id))!.ledger.map(e => e.event)).toEqual(['created', 'replied']);
  });
});

describe('POST /v1/tracked-responses', () => {
  const served = async () => {
    const t = await start();
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use((req, _res, next) => { req.auth = { sub: t.p.aliceGhii, owner: t.p.alice, roles: ['owner'], scopes: ['*'] } as never; next(); });
    app.use(trackedResponsesRouter(config, t.s, new Map()));
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = async (body: unknown) => {
      const r = await fetch(`${base}/v1/tracked-responses`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() as { error?: { code: string }; data?: { trackedResponse: { id: string } } } };
    };
    return { ...t, post, stop: () => server.close() };
  };
  const good = { watch: { key: 'bug.1', condition: { field: 'status', equals: 'done' } } };

  it('refuses a field of another type or a text over its limit, and stores nothing', async () => {
    const t = await served();
    try {
      const message_id = t.contract().source.messageId;
      for (const bad of [
        { title: { a: 1 } }, { title: 'x'.repeat(501) }, { response: { template: 'x'.repeat(100_001) } }, { response: { template: 5 } },
        { response: { inject: { field: ['a'] } } }, { watch: { key: 5, condition: good.watch.condition } }, { watch: 'x' }, { references: 'x' },
        { references: { a: 'x'.repeat(70_000) } }, { tier: {} }, { message_id: 7 },
      ]) {
        const r = await t.post({ message_id, ...good, ...bad });
        expect([JSON.stringify(bad).slice(0, 60), r.status, r.body.error?.code]).toEqual([JSON.stringify(bad).slice(0, 60), 400, 'INVALID_INPUT']);
      }
      expect(await contracts.listTrackedResponses(t.s, t.p.aliceGhii)).toEqual([]);
    } finally { t.stop(); }
  });

  it('takes a request with every field, one with the optional fields null, and text of any script', async () => {
    const t = await served();
    try {
      const message_id = t.contract().source.messageId;
      const all = await t.post({ message_id, ...good, title: 'خطأ 我能', tier: 'tracked', references: { notes: ['a'] }, response: { mode: 'approve', template: '{{title}} 👩‍💻', inject: { from: 'watch.value', field: 'note' } } });
      expect(all.status).toBe(201);
      expect(await contracts.getTrackedResponse(t.s, t.p.aliceGhii, all.body.data!.trackedResponse.id)).toMatchObject({ title: 'خطأ 我能', response: { mode: 'approve', template: '{{title}} 👩‍💻' } });
      expect((await t.post({ message_id, ...good, title: null, tier: null, references: null, response: null })).status).toBe(201);
    } finally { t.stop(); }
  });
});
