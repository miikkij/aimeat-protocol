/**
 * @file test/unit/federation-work-peer-answers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How two servers that work for each other read an answer and a repeat (security review portion 47):
 *   a provider's work is cancelled only on the home's signed text; one server fills at most its share of
 *   a provider's queue; a repeated step gets the answer again and stores nothing; a request the other server
 *   took is reported as taken although its answer was lost; and one function reads a status as done, try
 *   again or final, for the outbox of work and the copies to a person's home.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-work-peer-answers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (F-99db906758, F-b30f489956, F-bd31e3eb57, F-fb81715933, C6).
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());
vi.mock('../../src/utils/url-validator.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/utils/url-validator.js')>(), validateOutboundUrl: async () => ({ valid: true }),
}));

import { readPeerStatus } from '../../src/services/federation/internal/peer-answer.js';
import { refusalFor, type WorkStep } from '../../src/services/federation/work/wire.js';
import { receiveWorkStep } from '../../src/services/federation/work/receive.js';
import { createRemoteWork } from '../../src/services/federation/work/requester.js';
import { OUTBOX_NS, enqueueWorkStep, runWorkOutbox } from '../../src/services/federation/work/outbox.js';
import { acceptWork, deliverWork } from '../../src/services/work/lifecycle.js';
import { closeServers, link, makeServer, person, net, signedStep, workRow, type Server } from './federation-work-pair.js';

let n = 0;
const tc = () => `tc-1766100000${String(100 + n++)}-abcdef12`;
let home: Server; let prov: Server; let third: Server;
let bob: string; let alice: string;

beforeEach(async () => {
  await closeServers();
  const run = `${process.pid}-${n++}`;
  home = await makeServer(`aimeat-unit-pa-home-${run}`);
  prov = await makeServer(`aimeat-unit-pa-prov-${run}`, { workQueueMaxPending: 6 });
  third = await makeServer(`aimeat-unit-pa-third-${run}`);
  link(home, prov);
  link(third, prov);
  bob = await person(prov, 'bob');
  alice = await person(home, 'alice', 1000);
  const now = new Date().toISOString();
  await prov.storage.createAction({ id: 'act', providerGaii: bob, displayName: 'act', description: 'act', category: 'x', inputSchema: {}, outputSchema: {}, pricing: { tollMorsels: 2 }, tags: [], createdAt: now, updatedAt: now } as never);
}, 60_000);
afterAll(closeServers);

const statusAt = async (s: Server, code: string) => (await s.storage.getWork(code))?.status;
const stepsAt = async (s: Server, code: string) => (await s.storage.getWork(code))?.federation?.steps?.length ?? 0;
const receive = async (at: Server, from: Server, step: Omit<WorkStep, 'kind' | 'id' | 'from_node' | 'at'>) =>
  receiveWorkStep(at.deps, { node: from.nodeId, publicKey: from.publicKey, via: 'peer' }, (await signedStep(from, step)).signed);

describe('a provider\'s work and what its home answers', () => {
  it('an unsigned 404 changes nothing, says when the work ends, and the same move goes through later', async () => {
    const code = tc();
    await workRow(prov, home, 'provider', code, { status: 'pending' });
    await workRow(home, prov, 'requester', code, { status: 'pending' });
    net.instead.set(home.nodeId, () => ({ status: 404, body: { success: false, error: { code: 'NOT_FOUND', message: 'no such work' } } }));
    const out = await acceptWork(prov.deps, bob, code);
    expect(out).toMatchObject({ ok: false, status: 502, code: 'PEER_ANSWER_UNSIGNED', details: { peer_status: 404, ends_at: (await prov.storage.getWork(code))!.ttlExpiresAt } });
    expect(await statusAt(prov, code)).toBe('pending');
    net.instead.clear();
    expect((await acceptWork(prov.deps, bob, code)).ok).toBe(true);
    expect([await statusAt(prov, code), await statusAt(home, code)]).toEqual(['accepted', 'accepted']);
  });

  it('a refusal signed by somebody else, or for another step, changes nothing either', async () => {
    const code = tc();
    await workRow(prov, home, 'provider', code, { status: 'accepted' });
    const forge = async (step: WorkStep, by: Server) => ({ status: 404, body: { success: false, error: { code: 'NOT_FOUND', message: 'gone', details: { refusal: await refusalFor(by.storage, home.nodeId, step, { code: 'NOT_FOUND', http: 404, now: 'not_found' }) } } } });
    // The hub or another server between the two signs with its own key.
    const { step: earlier } = await signedStep(prov, { step: 'status', tracking_code: code, to_node: home.nodeId, status: 'delivered' });
    const answers = [await forge(earlier, third), await forge(earlier, home)];
    net.instead.set(home.nodeId, () => answers.shift() ?? null);
    for (let i = 0; i < 2; i++) expect((await deliverWork(prov.deps, bob, code, { done: 1 })).ok).toBe(false);
    expect(await statusAt(prov, code)).toBe('accepted');
  });

  it('the home\'s own signed answer that it holds no such work ends it here', async () => {
    const code = tc();
    await workRow(prov, home, 'provider', code, { status: 'accepted' });
    expect(await deliverWork(prov.deps, bob, code, { done: 1 })).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' });
    expect(await statusAt(prov, code)).toBe('cancelled');
    expect((await prov.storage.getGHII(bob))?.morselBalance).toBe(0);
  });
});

describe('one server and a provider\'s queue', () => {
  const request = (from: Server, who: string) => receive(prov, from, {
    step: 'request', tracking_code: tc(), to_node: prov.nodeId, action_id: 'act', requester: who, provider: bob, input: { n: 1 },
    ttl_expires_at: new Date(Date.now() + 29 * 86_400_000).toISOString(), priority: 'normal', toll: 2,
  });

  it('fills at most half of it, also when its requests arrive together, and another server still gets in', async () => {
    const answers = await Promise.all(Array.from({ length: 6 }, () => request(home, alice)));
    expect(answers.map(x => x.status).sort()).toEqual([201, 201, 201, 429, 429, 429]);
    const refused = answers.find(x => x.status === 429)!.body as { error: { code: string; details: Record<string, unknown> } };
    // The code an earlier version knows already.
    expect(refused.error).toMatchObject({ code: 'QUEUE_FULL', details: { open_from_your_server: 3, max_from_one_server: 3 } });
    expect(await prov.storage.listWorkByProvider(bob)).toHaveLength(3);
    expect((await request(third, `carol@${third.nodeId}`)).status).toBe(201);
  });

  it('a request past the share is refused to the person with nothing held', async () => {
    for (let i = 0; i < 3; i++) expect(await createRemoteWork(home.deps, alice, prov.nodeId, { action_id: 'act', provider_gaii: bob, input: { n: i } })).toHaveProperty('work');
    const before = (await home.storage.getGHII(alice))!.morselBalance;
    expect(await createRemoteWork(home.deps, alice, prov.nodeId, { action_id: 'act', provider_gaii: bob, input: { n: 9 } })).toMatchObject({ status: 502, code: 'PEER_REFUSED', details: { peer_status: 429, peer_error: { code: 'QUEUE_FULL' } } });
    expect((await home.storage.getGHII(alice))!.morselBalance).toBe(before);
  });
});

describe('a step that arrives again', () => {
  it('gets the signed answer again and stores nothing: a delivery, a rating, a cancellation and an answer to a dispute', async () => {
    const [code, rated, ended, disputed] = [tc(), tc(), tc(), tc()];
    await workRow(home, prov, 'requester', code, { status: 'accepted', cost: { toll: 0, networkFee: 0, total: 0, inEscrow: 0 } });
    await workRow(prov, home, 'provider', rated);
    await workRow(prov, home, 'provider', ended, { status: 'pending' });
    await workRow(home, prov, 'requester', disputed, { status: 'disputed' });
    const now = new Date().toISOString();
    await home.storage.createDispute({ id: 'dispute-0123456789abcdef', trackingCode: disputed, status: 'open', openedBy: alice, reason: 'half', createdAt: now, updatedAt: now });
    const cases: Array<[Server, Server, string, Omit<WorkStep, 'kind' | 'id' | 'from_node' | 'at'>]> = [
      [home, prov, code, { step: 'status', tracking_code: code, to_node: home.nodeId, status: 'delivered', output: { done: 1 } }],
      [prov, home, rated, { step: 'rating', tracking_code: rated, to_node: prov.nodeId, score: 5, comment: 'good' }],
      [prov, home, ended, { step: 'status', tracking_code: ended, to_node: prov.nodeId, status: 'cancelled', reason: 'left' }],
      [home, prov, disputed, { step: 'dispute', tracking_code: disputed, to_node: home.nodeId, event: 'contested', dispute_id: 'dispute-0123456789abcdef', reason: 'it was right' }],
    ];
    for (const [at, from, id, step] of cases) {
      expect((await receive(at, from, step)).status, step.step).toBe(200);
      const [stored, log] = [await stepsAt(at, id), (await home.storage.getDisputeAuditLog('dispute-0123456789abcdef')).length];
      for (let i = 0; i < 5; i++) {
        const out = await receive(at, from, step);
        expect(out.status, step.step).toBe(200);
        expect((out.body as { data: { ack: unknown } }).data.ack, 'the signed answer again').toBeTruthy();
      }
      expect(await stepsAt(at, id), `steps kept of a repeated ${step.step}`).toBe(stored);
      expect(await home.storage.getDisputeAuditLog('dispute-0123456789abcdef')).toHaveLength(log);
    }
    // Another score is no repeat: work is rated once.
    expect((await receive(prov, home, { step: 'rating', tracking_code: rated, to_node: prov.nodeId, score: 1 })).status).toBe(409);
    expect((await prov.storage.getWork(rated))?.rating?.score).toBe(5);
  });
});

describe('a request whose answer was lost', () => {
  it('is reported as taken when the provider\'s server moved it meanwhile, and the morsels stay held', async () => {
    const before = (await home.storage.getGHII(alice))!.morselBalance!;
    const real = prov.storage.createWork.bind(prov.storage);
    // The provider accepts at once: its step reaches the home before the answer to the request would.
    vi.spyOn(prov.storage, 'createWork').mockImplementationOnce(async w => {
      const made = await real(w);
      const accepted = await receive(home, prov, { step: 'status', tracking_code: made.trackingCode, to_node: home.nodeId, status: 'accepted' });
      expect(accepted.status).toBe(200);
      net.lose.add(prov.nodeId);
      return made;
    });
    const out = await createRemoteWork(home.deps, alice, prov.nodeId, { action_id: 'act', provider_gaii: bob, input: { n: 1 } });
    expect(out).toMatchObject({ work: { status: 'accepted' } });
    expect((await home.storage.getGHII(alice))!.morselBalance).toBeLessThan(before);
    const rows = await home.storage.listWorkByRequester(alice);
    expect(rows.map(w => w.status)).toEqual(['accepted']);
  });

  it('is reported as not made when nothing moved it, and everything held comes back', async () => {
    const before = (await home.storage.getGHII(alice))!.morselBalance;
    net.down.add(prov.nodeId);
    expect(await createRemoteWork(home.deps, alice, prov.nodeId, { action_id: 'act', provider_gaii: bob, input: { n: 1 } })).toMatchObject({ status: 502, code: 'UNREACHABLE' });
    expect((await home.storage.getGHII(alice))!.morselBalance).toBe(before);
  });
});

describe('one reading of another server\'s answer', () => {
  it('says done, again or final', () => {
    const read = Object.fromEntries([200, 201, 204, 400, 401, 403, 404, 408, 409, 410, 422, 425, 429, 500, 502, 503, 504].map(s => [s, readPeerStatus(s)]));
    expect(read).toEqual({
      200: 'done', 201: 'done', 204: 'done', 400: 'final', 401: 'final', 403: 'final', 404: 'final', 408: 'again', 409: 'final', 410: 'final',
      422: 'final', 425: 'again', 429: 'again', 500: 'again', 502: 'again', 503: 'again', 504: 'again',
    });
  });

  it('a queued rating that meets a 429 waits and arrives in a later round; a 400 ends it', async () => {
    const [code, bad] = [tc(), tc()];
    for (const c of [code, bad]) { await workRow(prov, home, 'provider', c); await workRow(home, prov, 'requester', c, { status: 'rated' }); }
    await enqueueWorkStep(home.storage, prov.nodeId, { step: 'rating', tracking_code: code, to_node: prov.nodeId, score: 5, comment: 'good' });
    net.instead.set(prov.nodeId, () => ({ status: 429, body: { success: false, error: { code: 'RATE_LIMITED', message: 'too many' } } }));
    expect(await runWorkOutbox(home.deps)).toMatchObject({ sent: 0, kept: 1 });
    // The wait after the first failure is over.
    const row = (await home.storage.listMemory(OUTBOX_NS, { prefix: 'item.', limit: 5 }))[0]!;
    await home.storage.setMemory({ ...row, value: { ...(row.value as object), next_at: new Date(0).toISOString() }, version: row.version + 1 });
    net.instead.clear();
    expect(await runWorkOutbox(home.deps)).toMatchObject({ sent: 1, kept: 0 });
    expect((await prov.storage.getWork(code))?.rating).toMatchObject({ score: 5, comment: 'good' });
    await enqueueWorkStep(home.storage, prov.nodeId, { step: 'rating', tracking_code: bad, to_node: prov.nodeId, score: 3 });
    await runWorkOutbox(home.deps);
    expect(await home.storage.listMemory(OUTBOX_NS, { prefix: 'item.', limit: 5 })).toHaveLength(0);
    expect((await prov.storage.getWork(bad))?.rating).toBeFalsy();
  });
});
