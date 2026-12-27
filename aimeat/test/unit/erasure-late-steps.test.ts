/**
 * @file test/unit/erasure-late-steps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The steps an account erasure runs after its commit, when the name is free and somebody
 *   takes it while they run, on both storage providers (security review, item 51.4b). A late step takes
 *   what the erased account left and nothing of the next holder of the name: not their AI job, not their
 *   home computer, not their connection to an account elsewhere, not what waits for another server. The
 *   open connections of the erased account are closed at the commit, before anybody can connect under the
 *   name again.
 *   The erasure is held open by a promise in one of its sweeps while the next holder registers and works.
 *   The model call is a stub that never answers; the job service, the stores and the erasure are real.
 * @usage cd aimeat && pnpm exec vitest run test/unit/erasure-late-steps.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 51.4b).
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, NODE, now, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';

vi.mock('../../src/services/ai/completion.js', () => ({
  AiCompletionError: class extends Error { code = 'AI_COMPLETION_FAILED'; },
  completeForOwner: vi.fn(() => new Promise(() => { /* never answers */ })),
}));

const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { generateKeyPair } = await import('../../src/auth/keypair.js');
const { AiJobService } = await import('../../src/services/ai-jobs/service.js');
const { readActiveIndex } = await import('../../src/services/ai-jobs/internal/store.js');
const { provideNodeService } = await import('../../src/services/node/context.js');
const { onAccountErasedEvent } = await import('../../src/services/event-bus.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');
const { forgetHomeComputersOf } = await import('../../src/services/home-link/ops.js');
const { forgetLinkedAccount } = await import('../../src/services/home-link/home-account.js');
const { changeAccountLink, readAccountLink } = await import('../../src/services/home-link-record/link-store.js');
const { registerHomeLinks } = await import('../../src/services/home-link-record/registry.js');
const { recordPeerOrigin } = await import('../../src/services/peer/origin.js');
const { deriveTierFlags } = await import('../../src/services/federation-record/tiers.js');
const { OUTBOX_NS, enqueueMemberCopy, enqueueWorkStep, purgeOutboxFor } = await import('../../src/services/federation/work/outbox.js');
const { openCall } = await import('../../src/services/federation/member-act/open-calls.js');
const { takeCall } = await import('../../src/services/federation/member-act/act-ledger.js');
const OTHER = 'other-node';

requirePostgresWhenAsked('erasure-late-steps');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };

beforeAll(async () => {
  setThisNodeId(NODE);
  for (const n of names) { const k = await generateKeyPair(); await storageOf(n).setNodeKey(k.publicKey, k.privateKey); }
});

async function register(s: TestStorage, name: string): Promise<void> {
  const at = now();
  await s.createOwner({ name, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: 'Dave', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  // What the new account does next has a later time than the account itself, as every request of a person has.
  while (now() === at) await new Promise((r) => setImmediate(r));
}

describe.each(names)('the name is taken while the late steps run (%s)', (which) => {
  /** Erase alice, and run `meanwhile` after the commit, before the steps that follow the sweeps. */
  async function eraseWith(s: TestStorage, p: People, meanwhile: () => Promise<void>): Promise<void> {
    const sweep = holdFirst(s, 'deleteOutboundRecordsOf', 'after');
    const erased = eraseOwner(s, NODE, p.alice, config);
    await sweep.began;
    expect(await s.getOwner(p.alice), 'the name is free').toBeNull();
    await meanwhile();
    sweep.release();
    expect((await erased).nameReservedFor).toBeUndefined();
    sweep.restore();
  }

  it('an AI job of the next holder stays, and the erased account\'s job goes', async () => {
    const s = storageOf(which); const p = await people(s);
    const jobs = new AiJobService({ ...config, aiJobSlots: 1 } as AimeatConfig, s);
    provideNodeService('aiJobs', jobs);
    const start = (key: string) => jobs.startJob({ prompt: 'x', result_key: key }, { ownerGhii: p.aliceGhii, createdBy: p.aliceGhii });
    const old = await start('out.old');
    let mine = '';
    await eraseWith(s, p, async () => { await register(s, p.alice); mine = (await start('out.mine')).job_id; });
    const listed = (await readActiveIndex(s, NODE)).filter((r) => r.ownerGhii === p.aliceGhii).map((r) => r.jobId);
    expect(listed, 'only the next holder\'s job is on the index').toEqual([mine]);
    expect(await jobs.getJob(p.aliceGhii, mine)).toMatchObject({ id: mine });
    expect(['queued', 'running']).toContain((await jobs.getJob(p.aliceGhii, mine))!.state);
    expect(jobs.stats().live).toBe(1);
    expect(await jobs.getJob(p.aliceGhii, old.job_id).catch(() => null)).toBeNull();
    await jobs.dropAccountJobs(p.aliceGhii);
  });

  it('a home computer and an account connection of the next holder stay, and the erased account\'s go', async () => {
    const s = storageOf(which); const p = await people(s);
    const peers = new Map<string, PeerInfo>();
    const deps = { config, storage: s, peers };
    registerHomeLinks(NODE, {
      closeForNode: () => {}, closeForOwner: () => {}, leaveJoined: async () => false,
      forgetAccount: async (...a: [string, string?]) => { await forgetHomeComputersOf(deps, ...a); await forgetLinkedAccount(deps, a[0]); },
    });
    const computer = async (): Promise<string> => {
      const id = `aimeat-unit-laptop-${randomUUID().slice(0, 8)}`;
      const peer = { nodeId: id, url: `https://hc-${id}.home.invalid`, publicKey: 'pk', status: 'offline', addedAt: now(), lastSeen: now(), ...deriveTierFlags('home'), tier: 'home' } as PeerInfo;
      peers.set(id, peer);
      await s.saveFederationPeer(peer);
      await recordPeerOrigin(s, { nodeId: id, source: 'home-computer', by: p.aliceGhii, url: peer.url, publicKey: 'pk', proof: 'signed-request', provenAt: now(), requestedAt: now() } as never);
      return id;
    };
    const connect = async (tryId: string) => {
      const created = new Date((await s.getGHII(p.aliceGhii))!.createdAt).toISOString();
      await changeAccountLink(deps, null, () => ({ try_id: tryId, state: 'ended', ghii: p.aliceGhii, created_at: created, url: 'http://online.test', node_id: 'online', asked_at: now() }));
    };
    const old = await computer();
    let mine = '';
    await eraseWith(s, p, async () => { await register(s, p.alice); mine = await computer(); await connect('mine'); });
    expect(await s.getFederationPeer(old)).toBeNull();
    expect((await s.getFederationPeer(mine))?.nodeId).toBe(mine);
    expect(peers.has(mine)).toBe(true);
    expect((await readAccountLink(deps))?.try_id).toBe('mine');
    // Nobody takes the name: the connection goes with the account.
    await eraseOwner(s, NODE, p.alice, config);
    expect(await readAccountLink(deps)).toBeNull();
    expect(await s.getFederationPeer(mine)).toBeNull();
  });

  /** What waits for another server for alice: a copy to her home, a rating with words, a call she made and one run for her. */
  async function waiting(s: TestStorage, p: People): Promise<{ copy: string; code: string; made: string; ran: string }> {
    const w = { copy: randomUUID(), code: `tc-${randomUUID().slice(0, 12)}`, made: `made-${randomUUID().slice(0, 10)}`, ran: `ran-${randomUUID().slice(0, 10)}` };
    await enqueueMemberCopy(s, { account: p.aliceGhii, home: `someone@${OTHER}`, message: { id: w.copy, senderGhii: p.bobGhii, body: 'hello', createdAt: now() } });
    await s.createWork({
      trackingCode: w.code, status: 'completed', actionId: 'a', providerGaii: `doer@${OTHER}`, requesterGaii: p.aliceGhii, input: {},
      cost: { toll: 0, networkFee: 0, total: 0, inEscrow: 0 }, ttlExpiresAt: new Date(Date.now() + 3600_000).toISOString(), createdAt: now(), updatedAt: now(),
      federation: { side: 'requester', peerNode: OTHER, via: 'peer', steps: [] },
    } as never);
    await enqueueWorkStep(s, OTHER, { step: 'rate', tracking_code: w.code, to_node: OTHER, rating: 5, comment: 'my words' } as never);
    await openCall(s, { request_id: w.made, node: OTHER, owner: p.aliceGhii, principal: p.aliceGhii, tool: 't', hold: 0, room: null, day: now().slice(0, 10) }, 1000);
    await takeCall(s, { request_id: w.ran, home: OTHER, account: p.aliceGhii, ghii: `someone@${OTHER}`, agent: 'x', tool: 't', hold: 0, day: now().slice(0, 10) });
    return w;
  }
  /** Which of `w` waits: the rating answers its words, or null when it goes without them. */
  async function waits(s: TestStorage, w: { copy: string; code: string; made: string; ran: string }) {
    const rows = (await s.listMemory(OUTBOX_NS, { limit: 1000 })).map((r) => ({ key: r.key, v: r.value as { copy?: { message: { id: string } }; step?: { tracking_code: string; comment?: string } } }));
    const rating = rows.find((r) => r.v.step?.tracking_code === w.code);
    return {
      copy: rows.some((r) => r.v.copy?.message.id === w.copy), rating: rating ? rating.v.step!.comment ?? null : 'gone',
      made: rows.some((r) => r.key === `call.${w.made}`), ran: rows.some((r) => r.key === `act.${OTHER}.${w.ran}`),
    };
  }
  const ALL = { copy: true, rating: 'my words', made: true, ran: true };
  const CLEARED = { copy: false, rating: null, made: false, ran: false };

  it('what waits for another server for the next holder stays, and the erased account\'s is cleared', async () => {
    const s = storageOf(which); const p = await people(s);
    const old = await waiting(s, p);
    expect(await waits(s, old)).toEqual(ALL);
    let mine = old;
    await eraseWith(s, p, async () => { await register(s, p.alice); mine = await waiting(s, p); });
    expect(await waits(s, old), 'the erased account\'s').toEqual(CLEARED);
    expect(await waits(s, mine), 'the next holder\'s').toEqual(ALL);
    // Nobody takes the name: everything under it is cleared.
    await eraseOwner(s, NODE, p.alice, config);
    expect(await waits(s, mine)).toEqual(CLEARED);
  });

  it('while the holder of the name is not known, only the work of the erasure itself loses its words', async () => {
    const s = storageOf(which); const p = await people(s);
    const w = await waiting(s, p); const other = await waiting(s, p);
    await purgeOutboxFor(s, [p.aliceGhii], [w.code], null);
    expect(await waits(s, w)).toEqual({ ...ALL, rating: null });
    expect(await waits(s, other)).toEqual(ALL);
    // Without a line the name alone decides, as for every other caller.
    await purgeOutboxFor(s, [p.aliceGhii]);
    expect(await waits(s, other)).toEqual(CLEARED);
  });

  it('the open connections are closed before the first step that somebody can take the name beside', async () => {
    const s = storageOf(which); const p = await people(s);
    const closed: string[] = [];
    provideNodeService('tunnel', { closeForOwner: (o: string, why?: string) => { closed.push(`tunnel ${o} ${why}`); } } as never);
    onAccountErasedEvent((e) => { if (e.owner === p.alice) closed.push(`sessions ${e.owner}`); });
    await eraseWith(s, p, async () => { expect(closed).toEqual([`tunnel ${p.alice} erased`, `sessions ${p.alice}`]); });
    expect(closed, 'once each').toHaveLength(2);
  });
});
