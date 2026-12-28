/**
 * @file test/unit/forwarded-call-goes-no-further.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A call that another server sent here is answered with what this server holds and is not sent on
 *   to a third one (Core FED-60). Two parts: the rule in services/federation-acts/forward.ts, which every tool
 *   that forwards uses, and the four actions of aimeat_reuse that ask the person's other servers. The person and
 *   their own agents here go on finding, taking and watching material there. The third server is a stand-in that
 *   signs its answers with its own key and writes down what reached it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/forwarded-call-goes-no-further.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT, verifyJWT } from '../../src/auth/jwt.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const ONLINE = 'aimeat-unit-online';
const THIRD = 'aimeat-unit-third';
const HOME = 'aimeat-unit-home';
const ALICE = `alice@${ONLINE}`;
const WORDS = ['memory:read', 'memory:write', 'organism:read'];

/** The input of each call that reached the third server. */
const reached: Array<Record<string, unknown>> = [];
let thirdKey: { publicKey: string; privateKey: string };

const TERMS = { licence: 'CC-BY-4.0', uses: { commercial: 'yes', publish: 'yes', modify: 'yes', ai: 'yes' }, attribution: 'yes' };
const answerOf = (input: Record<string, unknown>): unknown => {
  switch (input.action) {
    case 'find': return { items: [{ id: 'pkg:bob/prices', title: 'City prices', description: 'Prices by city', kind: 'data', maker: 'bob', terms: TERMS }], total: 1 };
    case 'take': return { receipt: { material: { id: 'pkg:bob/prices', title: 'City prices', maker: 'bob' }, terms: TERMS, credit: 'City prices, bob' }, read: { tool: 'aimeat_datapackage_export', input: { ref: 'bob/prices' } } };
    case 'watch': return { watch: { id: 'watch-0a1b2c3d' } };
    default: return { ended: true };
  }
};
vi.mock('../../src/utils/peer-fetch.js', async (orig) => ({
  ...(await orig<object>()),
  peerFetch: async (_url: string, init: { body: string }) => {
    const b = JSON.parse(init.body) as Record<string, unknown> & { input: Record<string, unknown> };
    reached.push(b.input);
    const result = answerOf(b.input);
    const receipt = await signReceipt(thirdKey.privateKey, {
      request_id: String(b.request_id), node: THIRD, home: ONLINE, ghii: String(b.ghii), agent: String(b.agent), tool: String(b.tool),
      status: 200, result_hash: inputHash(result), at: new Date().toISOString(),
    });
    return { ok: true, status: 200, json: { data: { ok: true, status: 200, result, memberships: [], receipt } } };
  },
}));
// The person let their AI here act on the third server; their identifier's log is no part of this.
vi.mock('../../src/services/federation-acts/internal/consent.js', async (orig) => ({ ...(await orig<object>()), hasActConsent: async () => true }));
vi.mock('../../src/services/identity-record/person-store.js', async (orig) => ({ ...(await orig<object>()), homeLogOf: async () => ({ id: undefined }) }));

const { inputHash, signReceipt } = await import('../../src/services/federation/member-act/wire.js');
const { forwardToolCall, registerForwarding } = await import('../../src/services/federation-acts/forward.js');
const { recordMemberships } = await import('../../src/services/federation/member-act/memberships.js');
const { callerFromAuth } = await import('../../src/services/caller-context.js');
const { reuseFind, reuseTake, reuseUnwatch, reuseUses, reuseWatch, reuseWatches } = await import('../../src/services/reuse/service.js');

const config = { ...loadConfig().config, nodeId: ONLINE, baseUrl: 'http://online.test', reuseCatalogues: [] } as unknown as AimeatConfig;
let storage: Storage;
let peers: Map<string, PeerInfo>;

beforeAll(async () => {
  const k = await generateKeyPair();
  await initNodeKeys(k.publicKey, k.privateKey);
  setThisNodeId(ONLINE);
  thirdKey = await generateKeyPair();
});

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const k = await generateKeyPair();
  await storage.setNodeKey(k.publicKey, k.privateKey);
  const now = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: now });
  await storage.createGHII({ ghii: ALICE, username: 'alice', nodeId: ONLINE, ownerName: 'alice', displayName: 'Alice', verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
  peers = new Map([[THIRD, { nodeId: THIRD, url: 'http://third.test', status: 'active', publicKey: thirdKey.publicKey, tier: 'member' } as unknown as PeerInfo]]);
  registerForwarding({ storage, config, peers }, ONLINE);
  await recordMemberships(storage, ALICE, THIRD, []);
  reached.length = 0;
});

/** The caller of a verified token of one of alice's agents; `relay` when another server sent the call. */
async function agent(relay?: string) {
  const token = await issueJWT({ sub: `${relay ? 'home-abc123' : 'claude'}#${ALICE}`, owner: 'alice', node: ONLINE, roles: ['agent'], scopes: WORDS, ...(relay ? { relay } : {}) }, 60);
  return callerFromAuth((await verifyJWT(token))!, ONLINE, storage);
}
const deps = () => ({ storage, config });
const data = <T>(r: { ok: true; data: T } | { ok: false; code?: string }): T => {
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r)}`);
  return r.data;
};

describe('a call another server sent here', () => {
  it('is refused by forwardToolCall, for every tool, before anything leaves', async () => {
    for (const tool of ['aimeat_reuse', 'aimeat_workspace_read', 'aimeat_dm_send']) {
      const out = await forwardToolCall({ storage, config, peers },
        { principal: `home-abc123#${ALICE}`, ownerGhii: ALICE, scopes: ['*'], relay: HOME }, { node: THIRD, tool, input: { action: 'find' } });
      expect(out).toMatchObject({ ok: false, status: 403, code: 'NOT_FORWARDED' });
    }
    expect(reached).toEqual([]);
  });

  it('finds what this server holds, and says that no other server was asked', async () => {
    const who = await agent(HOME);
    for (const where of [['nodes'], ['here', 'nodes'], undefined]) {
      const found = data(await reuseFind(deps(), who, { q: 'city prices', ...(where ? { where } : {}) }));
      expect(found.items).toEqual([]);
      expect(found.asked.map(a => a.where)).toEqual(where && !where.includes('here') ? [] : [ONLINE]);
      expect(found.unreached).toEqual([{ where: 'nodes', code: 'NOT_FORWARDED', message: expect.stringContaining('came from another server') }]);
    }
    // A search of this server alone is a whole answer.
    expect(data(await reuseFind(deps(), who, { q: 'city prices', where: ['here'] })).unreached).toEqual([]);
    expect(reached).toEqual([]);
  });

  it('takes nothing on a third server and writes no receipt', async () => {
    const who = await agent(HOME);
    const out = await reuseTake(deps(), who, { id: `pkg:bob@${THIRD}/prices`, purpose: 'The letter' });
    expect(out).toMatchObject({ ok: false, status: 403, code: 'NOT_FORWARDED' });
    expect(reached).toEqual([]);
    expect(data(await reuseUses(deps(), who, {})).total).toBe(0);
  });

  it('saves its search here only and says so', async () => {
    const who = await agent(HOME);
    const saved = data(await reuseWatch(deps(), who, { q: 'city prices' }));
    expect(saved.watch.elsewhere).toEqual([]);
    expect(saved.note).toContain('other servers were not asked');
    expect(data(await reuseWatches(deps(), who)).watches).toHaveLength(1);
    expect(reached).toEqual([]);
  });

  it('ends a search the person saved, here, and names the server that still has it', async () => {
    const own = data(await reuseWatch(deps(), await agent(), { q: 'city prices' })).watch;
    reached.length = 0;
    const who = await agent(HOME);
    expect(data(await reuseUnwatch(deps(), who, { watch: own.id }))).toEqual({ ended: own.id, still_on: [THIRD] });
    expect(data(await reuseWatches(deps(), who)).watches).toEqual([]);
    expect(reached).toEqual([]);
  });
});

describe('the person\'s own agent here', () => {
  it('finds, takes, watches and ends the watch on the person\'s other server', async () => {
    const who = await agent();
    const found = data(await reuseFind(deps(), who, { q: 'city prices', where: ['nodes'] }));
    expect(found.items.map(i => i.id)).toEqual([`pkg:bob@${THIRD}/prices`]);
    expect(found.unreached).toEqual([]);
    const taken = data(await reuseTake(deps(), who, { id: found.items[0].id, purpose: 'The letter' }));
    expect(taken.receipt.material.where).toBe(THIRD);
    const saved = data(await reuseWatch(deps(), who, { q: 'city prices' }));
    expect(saved.watch.elsewhere).toEqual([THIRD]);
    expect(saved.note).not.toContain('not asked');
    expect(data(await reuseUnwatch(deps(), who, { watch: saved.watch.id })).still_on).toEqual([]);
    expect(reached.map(i => i.action)).toEqual(['find', 'take', 'watch', 'unwatch']);
  });
});
