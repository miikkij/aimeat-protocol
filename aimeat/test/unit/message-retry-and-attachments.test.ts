/**
 * @file test/unit/message-retry-and-attachments.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two retry lists of direct messages and what writes a stored message while they run
 *   (security review portion 59): a field another node set does not stop the attachment sweep
 *   (F-a0c4099268), one account's waiting messages do not take every place of the retry
 *   (F-de32764715), a waiting message its own sender marks as read is still delivered (F-a8093bfd30), a
 *   transcript and a copied file are both kept (coherence C5), and a person's group invitations are found
 *   by their exact name (F-735a81df22). SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/message-retry-and-attachments.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 *   v1.0.1 — 2026-12-26 — The rounds of the retry job end with their test. On PostgreSQL they piled up, and one
 *     that outlived its test copied the file of a later test, which then read a file not yet copied.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, holdFirst, now, people, twoProviders, until, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import type { DirectMessageAttachment, DirectMessageRecord } from '../../src/storage/interface.js';
import { sweepReferenceAttachments } from '../../src/services/message-attachments/duplication.js';
import { normalizeInboundAttachments } from '../../src/services/message/internal/inbound-attachments.js';
import { startMessageRetryJob, type DeliveryCtx } from '../../src/services/message-delivery/delivery.js';
import { listGroupInvitations, takeRemovedAgentOutOfGroups } from '../../src/services/conversation/group-manage.js';
import { messagesRouter } from '../../src/routes/messages.js';

// The provider call of the transcription, held open by the test that needs it.
const provider = vi.hoisted(() => ({ call: null as null | (() => Promise<unknown>) }));
vi.mock('../../src/services/ai/transcription.js', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  transcribeForOwner: () => provider.call!(),
}));

requirePostgresWhenAsked('message-retry-and-attachments');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, messageRetryTtlHours: 168 } as AimeatConfig;
const ctxOf = (s: TestStorage): DeliveryCtx => ({ config, storage: s, peers: new Map() }) as unknown as DeliveryCtx;
beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); });

const tagged = (name: string) => `${name}${randomUUID().slice(0, 8)}@${NODE}`;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const HOUR = 3600_000;

function message(owner: string, over: Partial<DirectMessageRecord>): DirectMessageRecord {
  const id = over.id ?? randomUUID();
  return {
    id, ownerGhii: owner, conversationId: `conv-${id}`, senderGhii: owner, recipientGhii: 'erin@away-node', body: 'hello',
    status: 'queued', direction: 'outbound', origin: 'local', originNodeId: NODE, createdAt: now(), ...over,
  } as DirectMessageRecord;
}
const held = (id: string, over: Record<string, unknown> = {}): DirectMessageAttachment => ({
  id, inline: false, storageKey: `file-${id}`, ownerGhii: 'erin@away-node', originNodeId: 'away-node', mode: 'reference',
  mime: 'audio/webm', size: 5, kind: 'audio', ...over,
}) as unknown as DirectMessageAttachment;
const inbound = (owner: string, attachments: DirectMessageAttachment[], over: Partial<DirectMessageRecord> = {}): DirectMessageRecord =>
  message(owner, { senderGhii: 'erin@away-node', recipientGhii: owner, direction: 'inbound', status: 'delivered', attachments, ...over });

/** Every message of these mailboxes, removed after the test: the lists are the whole node's. */
async function cleared(s: TestStorage, work: (store: (m: DirectMessageRecord) => Promise<string>) => Promise<void>): Promise<void> {
  const made: Array<[string, string]> = [];
  try {
    await work(async m => { await s.createDirectMessage(m); made.push([m.id, m.ownerGhii]); return m.id; });
  } finally { for (const [id, owner] of made) await s.deleteDirectMessage(id, owner); }
}

/** The message routes over `s`, asked as the person named in `x-as`. */
async function withApp(s: TestStorage, work: (base: string) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { const as = String(req.headers['x-as']); req.auth = { sub: as, owner: as, node: NODE, roles: ['owner'], scopes: ['*'] } as never; next(); });
  app.use(messagesRouter(config, s, new Map()));
  const server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  try { await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); } finally { server.close(); }
}

describe.each(names)('the retry lists of direct messages (%s)', which => {
  beforeEach(() => setThisNodeId(NODE));

  it('a held file is found while another message has a value in `expired` that is no yes or no', async () => {
    const s = storageOf(which);
    const [alice, bob] = [tagged('alice'), tagged('bob')];
    await cleared(s, async store => {
      const bad = await store(inbound(bob, [held('a1', { expired: 'x' })], { createdAt: ago(2 * HOUR) }));
      const good = await store(inbound(alice, [held('a2')], { createdAt: ago(HOUR) }));
      const listed = (await s.listInboundWithAttachments(200)).map(m => m.id);
      expect(listed, 'the message of the other person').toContain(good);
      expect(listed, 'a value that is not true has not ended the file').toContain(bad);
      expect((await s.getDirectMessage(bad, bob))?.attachments).toHaveLength(1);
    });
  });

  it('such a stored message ends at the normal time limit, and a file that has ended is not listed', async () => {
    const s = storageOf(which);
    const bob = tagged('bob');
    await cleared(s, async store => {
      const old = await store(inbound(bob, [held('a1', { expired: 'x' })], { createdAt: ago(200 * HOUR) }));
      const ended = await store(inbound(bob, [held('a2', { expired: true })], { createdAt: ago(HOUR) }));
      await sweepReferenceAttachments(ctxOf(s));
      expect((await s.getDirectMessage(old, bob))?.attachments?.[0].expired).toBe(true);
      const listed = (await s.listInboundWithAttachments(200)).map(m => m.id);
      expect(listed).not.toContain(old);
      expect(listed).not.toContain(ended);
    });
  });

  it("the waiting messages of one account leave a place for another person's", async () => {
    const s = storageOf(which);
    const [alice, bob] = [tagged('alice'), tagged('bob')];
    await cleared(s, async store => {
      // Alice's agent writes in her name too: one account, whoever of it sends.
      for (let i = 0; i < 210; i++) await store(message(i % 2 ? alice : `helper#${alice}`, { recipientGhii: `x${i}@no-such-node`, createdAt: ago(3 * HOUR - i) }));
      const waits = await store(message(bob, { createdAt: ago(HOUR) }));
      const window = await s.listOutboundForRetry(200);
      expect(window.length).toBeLessThanOrEqual(200);
      expect(window.map(m => m.id)).toContain(waits);
    });
  }, 60_000);

  it('the held files of one account leave a place for another person\'s', async () => {
    const s = storageOf(which);
    const [alice, bob] = [tagged('alice'), tagged('bob')];
    await cleared(s, async store => {
      for (let i = 0; i < 205; i++) await store(inbound(alice, [held(`a${i}`)], { createdAt: ago(3 * HOUR - i) }));
      const waits = await store(inbound(bob, [held('b')], { createdAt: ago(HOUR) }));
      expect((await s.listInboundWithAttachments(200)).map(m => m.id)).toContain(waits);
    });
  }, 60_000);

  it('the rounds of the retry job reach every waiting message, oldest first inside a round', async () => {
    const s = storageOf(which);
    const accounts = [tagged('alice'), tagged('bob'), tagged('carol')];
    await cleared(s, async store => {
      const ids = new Set<string>();
      for (let i = 0; i < 21; i++) ids.add(await store(message(accounts[i % 7 === 0 ? 1 : i % 5 === 0 ? 2 : 0], { createdAt: ago(3 * HOUR - i * 1000) })));
      // The job asks for 200; a window of 5 shows its rounds with few rows. The other rows of the node do not matter.
      const real = s.listOutboundForRetry.bind(s);
      const rounds: DirectMessageRecord[][] = [];
      // A round begins every 5 ms and may take longer, so on a slow database rounds would pile up and go on
      // into the next tests. The job has a view of its own, where a round is one read, after the read before it,
      // and claims, copies and prunes nothing: the last read is the end of the job.
      let last: Promise<unknown> = Promise.resolve();
      const view = Object.create(s, {
        createMemoryIfAbsent: { value: undefined },
        listInboundWithAttachments: { value: async () => [] },
        pruneMessageDeliveryLogs: { value: async () => 0 },
        listOutboundForRetry: { value: async (_limit?: number, ...rest: unknown[]) => {
          last = last.then(async () => { rounds.push(await (real as (...a: unknown[]) => Promise<DirectMessageRecord[]>)(5, ...rest)); });
          await last;
          return [];
        } },
      }) as TestStorage;
      const job = startMessageRetryJob({ ...config, messageRetryIntervalMs: 5 }, view, new Map());
      try {
        await until(async () => {
          const seen = new Set(rounds.flat().map(m => m.id));
          return [...ids].every(id => seen.has(id)) || rounds.length > 90;
        }, 'the rounds');
      } finally { clearInterval(job); await last; }
      const seen = new Set(rounds.flat().map(m => m.id));
      expect([...ids].filter(id => !seen.has(id)), 'messages no round reached').toEqual([]);
      for (const r of rounds) expect(r.map(m => m.createdAt)).toEqual(r.map(m => m.createdAt).sort());
    });
  }, 60_000);

  it('a waiting message its own sender marks as read still waits for delivery', async () => {
    const s = storageOf(which);
    const alice = tagged('alice');
    await cleared(s, async store => {
      const id = await store(message(alice, {}));
      const answer = await s.markMessageRead(id, alice);
      expect(answer?.id).toBe(id);
      expect((await s.getDirectMessage(id, alice))?.status).toBe('queued');
      expect((await s.getDirectMessage(id, alice))?.readAt).toBeUndefined();
      expect((await s.listOutboundForRetry(200)).map(m => m.id)).toContain(id);
      // A received one is read, as before.
      const got = await store(inbound(alice, []));
      expect(await s.markMessageRead(got, alice)).toMatchObject({ status: 'read' });
      expect((await s.getDirectMessage(got, alice))?.readAt).toBeTruthy();
    });
  });

  it('PATCH /v1/messages/:id/read on it answers the message and leaves its delivery', async () => {
    const s = storageOf(which);
    const alice = tagged('alice');
    await cleared(s, async store => withApp(s, async base => {
      const id = await store(message(alice, {}));
      const res = await fetch(`${base}/v1/messages/${id}/read`, { method: 'PATCH', headers: { 'x-as': alice.split('@')[0]! } });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { data: { message: { id: string } } }).data.message.id).toBe(id);
      expect((await s.getDirectMessage(id, alice))?.status).toBe('queued');
      expect((await s.listOutboundForRetry(200)).map(m => m.id)).toContain(id);
    }));
  });
});

describe('what another node may say about an attachment', () => {
  it('not that it has ended here', () => {
    const [a] = normalizeInboundAttachments([held('a1', { expired: true, name: 'song.webm', version: '2026-12-01T00:00:00.000Z' })], 'erin@away-node', 'away-node')!;
    expect(a).not.toHaveProperty('expired');
    expect(a).toMatchObject({ id: 'a1', name: 'song.webm', version: '2026-12-01T00:00:00.000Z', mode: 'reference' });
  });
});

describe.each(names)('a transcript and a copied file (%s)', which => {
  beforeEach(() => setThisNodeId(NODE));

  /** alice sent bob two files, one copied already and one still held. */
  async function twoFiles(s: TestStorage, store: (m: DirectMessageRecord) => Promise<string>) {
    const p = await people(s);
    for (const [owner, key] of [[p.aliceGhii, 'two'], [p.bobGhii, 'copied-one']]) {
      await s.createStorageFile({ key, ownerGaii: owner, visibility: 'private', mimeType: 'audio/webm', size: 5, data: Buffer.from('sound'), tags: [], createdAt: ago(2 * HOUR) });
    }
    const local = { ownerGhii: p.aliceGhii, originNodeId: NODE };
    const id = await store(inbound(p.bobGhii, [
      held('one', { ...local, storageKey: 'one', mode: 'duplicate', localKey: 'copied-one' }), held('two', { ...local, storageKey: 'two', version: ago(2 * HOUR) }),
    ], { senderGhii: p.aliceGhii, createdAt: ago(HOUR) }));
    const file = await s.getStorageFileMeta(p.aliceGhii, 'two');
    await s.updateMessageAttachments(id, p.bobGhii, (await s.getDirectMessage(id, p.bobGhii))!.attachments!.map(a => (a.id === 'two' ? { ...a, version: file!.createdAt } : a)));
    return { p, id };
  }
  const state = async (s: TestStorage, id: string, owner: string) =>
    (await s.getDirectMessage(id, owner))!.attachments!.map(a => `${a.id}:${a.mode}:${a.transcript?.text ?? '-'}`);

  it('are both kept when the transcript is stored while the sweep copies', async () => {
    const s = storageOf(which);
    await cleared(s, async store => {
      const { p, id } = await twoFiles(s, store);
      const hold = holdFirst(s, 'createStorageFile', 'before', a => (a[0] as { ownerGaii: string }).ownerGaii === p.bobGhii);
      const sweeping = sweepReferenceAttachments(ctxOf(s));
      await hold.began;
      const cur = (await s.getDirectMessage(id, p.bobGhii))!.attachments!;
      await s.updateMessageAttachments(id, p.bobGhii, cur.map(a => (a.id === 'one' ? { ...a, transcript: { text: 'hi', by: 'recipient', at: now() } } : a)));
      hold.release();
      await sweeping;
      hold.restore();
      expect(await state(s, id, p.bobGhii)).toEqual(['one:duplicate:hi', 'two:duplicate:-']);
    });
  }, 60_000);

  it('are both kept when the sweep copies while the transcription runs', async () => {
    const s = storageOf(which);
    await withApp(s, async base => {
      await cleared(s, async store => {
        const { p, id } = await twoFiles(s, store);
        let began!: () => void, finish!: () => void;
        const started = new Promise<void>(r => { began = r; });
        const ends = new Promise<void>(r => { finish = r; });
        provider.call = async () => {
          began(); await ends;
          return { text: 'hi', model: 'm', language: 'en', seconds: 1, usage: { costUsd: 0, costExact: true }, budget: { dailyBudgetUsd: 1, spentTodayUsd: 0, remainingUsd: 1 } };
        };
        const asked = fetch(`${base}/v1/messages/${id}/attachments/one/transcribe`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-as': p.bob }, body: '{}',
        });
        await Promise.race([started, asked.then(async r => { throw new Error(`answered before the provider: ${r.status} ${await r.text()}`); })]);
        await sweepReferenceAttachments(ctxOf(s));
        expect(await state(s, id, p.bobGhii), 'the sweep has copied the other file').toEqual(['one:duplicate:-', 'two:duplicate:-']);
        finish();
        expect((await asked).status).toBe(200);
        expect(await state(s, id, p.bobGhii)).toEqual(['one:duplicate:hi', 'two:duplicate:-']);
      });
    });
  }, 60_000);
});

describe.each(names)('group invitations of one mailbox (%s)', which => {
  beforeEach(() => setThisNodeId(NODE));
  const group = (s: TestStorage, invited: string[], at: string) => s.createConversation({
    id: `conv-${randomUUID()}`, kind: 'group', participants: ['dave@node-x', 'erin@node-x'], invited, createdBy: 'dave@node-x', subject: 'Trip', createdAt: at, updatedAt: at,
  } as never);

  it('are found by the exact name, whatever number of groups invite a namesake', async () => {
    const s = storageOf(which);
    const name = `lice${randomUUID().slice(0, 8)}`;
    const alice = `${name}@${NODE}`;
    const own = await group(s, [alice], ago(3 * HOUR));
    const agents = await group(s, [`helper#${alice}`], ago(2 * HOUR));
    for (let i = 0; i < 205; i++) await group(s, [`ma${alice}`, `bot#ma${alice}`], ago(HOUR - i));
    const found = (await listGroupInvitations({ storage: s }, alice)).map(i => i.conversation_id);
    expect(found).toEqual([agents.id, own.id]);
    expect((await listGroupInvitations({ storage: s }, `ma${alice}`)).length).toBe(100);
  }, 60_000);

  it('of a removed agent are all taken back, past the longest page', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const ids: string[] = [];
    for (let i = 0; i < 505; i++) ids.push((await group(s, [p.star, 'carol@node-x'], ago(HOUR + i * 1000))).id);
    const kept = await group(s, [p.scout, 'carol@node-x'], ago(HOUR));
    await takeRemovedAgentOutOfGroups({ storage: s }, p.star);
    const left: string[] = [];
    for (const id of ids) if ((await s.getConversation(id))?.invited?.includes(p.star)) left.push(id);
    expect(left).toEqual([]);
    expect((await s.getConversation(ids[504]))?.invited).toEqual(['carol@node-x']);
    expect((await s.getConversation(kept.id))?.invited, "the person's other agent keeps its invitation").toContain(p.scout);
  }, 120_000);
});
