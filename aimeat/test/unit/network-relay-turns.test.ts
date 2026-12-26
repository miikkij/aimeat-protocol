/**
 * @file test/unit/network-relay-turns.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a hub keeps for a member that is away, by sender (security review portion 47): a partner
 *   network's member of the same node id has a room of its own, and one sender's envelopes that the member
 *   cannot take yet do not keep the others' from it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-relay-turns.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
/** Every other server is away; no network. */
vi.mock('../../src/utils/peer-fetch-named.js', async () => ({ peerFetchNamed: (await import('../../src/utils/peer-fetch.js')).peerFetch }));
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: vi.fn(async () => ({ ok: false, reason: 'unreachable', message: 'no answer' })),
}));
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: vi.fn(async () => ({ valid: true })),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { encryptionBundle } from '../../src/auth/node-enc-key.js';
import { createNetwork, getHubNetwork, issueCredential, saveMembership, NETWORK_GAII, type Membership } from '../../src/services/federation/network/store.js';
import { defaultRoles, type SignedDocument } from '../../src/services/federation/network/documents.js';
import { AGREEMENT_KIND, putAgreement, type NetworkAgreement } from '../../src/services/federation/network/agreement.js';
import { buildEnvelope } from '../../src/services/federation/network/internal/relay-envelope.js';
import { relayFromPartner } from '../../src/services/federation/network/relay-agreement.js';
import { relayEnvelope } from '../../src/services/federation/network/relay-hub.js';
import { receiveRelayed } from '../../src/services/federation/network/relay-receive.js';
import { dropHeld, heldFor, holdEnvelope } from '../../src/services/federation/network/relay-hold.js';

const KB = 1024;
async function server(nodeId: string) {
  const st = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const kp = await generateKeyPair();
  await st.setNodeKey(kp.publicKey, kp.privateKey);
  return { st, kp, config: { nodeId, baseUrl: `https://${nodeId}.test`, federationTimeoutMs: 300 } };
}
type Server = Awaited<ReturnType<typeof server>>;
const admit = async (hub: Server, network: string, nodeId: string, publicKey: string) =>
  issueCredential(hub.st, hub.config, network, { nodeId, nodeUrl: `https://${nodeId}.test`, publicKey, role: 'sisainen' });

describe('whose room a sender of a partner network fills', () => {
  it('a partner network\'s member of the same node id does not use up the room of this network\'s own member', async () => {
    const NAME = 'aimeat-ft2-same'; const AGR = 'agr-ft2sameroom01';
    const k = await server('aimeat-ft2-hub-k'); const k2 = await server('aimeat-ft2-hub-k2');
    await createNetwork(k.st, k.config, { id: 'neta', name: 'A', createdBy: 'alice', roles: defaultRoles() });
    await createNetwork(k2.st, k2.config, { id: 'netb', name: 'B', createdBy: 'bob', roles: defaultRoles() });
    const away = Array.from({ length: 6 }, (_, i) => `aimeat-ft2-away-${i}`);
    for (const w of away) await admit(k2, 'netb', w, `k-${w}`);
    const own = await admit(k2, 'netb', NAME, 'k-own');
    // Another server under the same node id, admitted by the partner network's hub, which knows no other.
    const partners = await admit(k, 'neta', NAME, 'k-somebody-else');
    const valid_until = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const doc: NetworkAgreement = {
      kind: AGREEMENT_KIND, id: AGR, version: 1, valid_until, at: new Date().toISOString(),
      sides: [
        { network: 'neta', hub: k.config.nodeId, hub_url: k.config.baseUrl, hub_key: k.kp.publicKey, hub_pq_key: null, map: { sisainen: 'sisainen' } },
        { network: 'netb', hub: k2.config.nodeId, hub_url: k2.config.baseUrl, hub_key: k2.kp.publicKey, hub_pq_key: null, map: { sisainen: 'sisainen' } },
      ],
    };
    const text = JSON.stringify(doc);
    const rec = await putAgreement(k2.st, AGR, () => ({
      id: AGR, state: 'active', valid_until, proposed_at: new Date().toISOString(), network: 'netb', outgoing: false,
      signed: { text, signatures: {} }, our_map: { sisainen: 'sisainen' }, their_map: { sisainen: 'sisainen' },
      partner: { network: 'neta', hub: k.config.nodeId, hub_url: k.config.baseUrl, hub_key: k.kp.publicKey, hub_pq_key: null },
    }));
    const outside = (to: string, bytes: number, credential: SignedDocument) =>
      ({ kind: 'aimeat.relayed/v1', type: 'message', id: randomUUID(), from_node: NAME, to_node: to, sent_at: new Date().toISOString(), sender_credential: credential, box: { ct: 'c'.repeat(bytes) }, signature: 'x' });
    const fromOwn = async (to: string) => {
      const n = (await getHubNetwork(k2.st, 'netb'))!;
      const out = await relayEnvelope({ storage: k2.st, config: k2.config }, n, n.members.find(m => m.serial === own.member.serial)!, { ...outside(to, 2 * KB, own.credential), network: 'netb', hub: k2.config.nodeId });
      return out.ok ? out.status : out.code;
    };
    const fromPartner = async (to: string, bytes: number) => {
      const envelope = { ...outside(to, bytes, partners.credential), network: 'neta', hub: k.config.nodeId, to_network: 'netb', to_hub: k2.config.nodeId, agreement: AGR };
      const out = await relayFromPartner({ storage: k2.st, config: k2.config }, rec, { envelope });
      return out.ok ? out.status : out.code;
    };
    // The designed use: a member's message to a server that is away is kept for it.
    expect(await fromOwn(away[5]!)).toBe(202);
    let passed = 0;
    for (const bytes of [900 * KB, 100 * KB, 10 * KB, 1 * KB]) for (const w of away.slice(0, 5)) for (let i = 0; i < 12; i++) if (await fromPartner(w, bytes) === 202) passed++;
    expect(passed).toBeGreaterThan(20);
    expect(await fromOwn(away[5]!), 'the own member writes to a server the other one never wrote to').toBe(202);
  }, 60_000);
});

describe('what one sender\'s kept envelopes do to the others', () => {
  it('messages the member cannot take yet do not keep another sender\'s message from it', async () => {
    const R = 'aimeat-ft2-r'; const X = 'aimeat-ft2-rebuilt'; const Q = 'aimeat-ft2-quiet';
    const h1 = await server('aimeat-ft2-h1'); const h2 = await server('aimeat-ft2-h2');
    const r = await server(R); const xOld = await server(X); const xNew = await server(X); const q = await server(Q);
    await createNetwork(h1.st, h1.config, { id: 'net1', name: '1', createdBy: 'alice', roles: defaultRoles() });
    await createNetwork(h2.st, h2.config, { id: 'net2', name: '2', createdBy: 'bob', roles: defaultRoles() });
    const join = async (h: Server, network: string, s: Server): Promise<Membership> => {
      const out = await admit(h, network, s.config.nodeId, s.kp.publicKey);
      const n = (await getHubNetwork(h.st, network))!;
      return {
        network, hub: h.config.nodeId, hubUrl: h.config.baseUrl, hubPublicKey: h.kp.publicKey, role: 'sisainen', serial: out.member.serial, expiresAt: out.member.expiresAt, credential: out.credential,
        rulesVersion: n.rulesVersion, rules: n.rules, revocationsVersion: n.revocationsVersion, revocations: n.revocations, joinedAt: new Date().toISOString(),
      };
    };
    await saveMembership(r.st, await join(h1, 'net1', r));
    await saveMembership(r.st, await join(h2, 'net2', r));
    await r.st.createOwner({ name: 'bob', displayName: 'bob', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
    const [x2, x1, q1] = [await join(h2, 'net2', xOld), await join(h1, 'net1', xNew), await join(h1, 'net1', q)];
    const config = { ...r.config, federationUnvouchedNetworkTier: 'member' } as unknown as AimeatConfig;
    const deps = { config, storage: r.st as Storage, peers: new Map<string, PeerInfo>() };
    const envelope = async (s: Server, m: Membership, body: string) => (await buildEnvelope(s.st, s.config.nodeId, {
      membership: m, type: 'message', toNode: R, toBundle: await encryptionBundle(R, r.kp.privateKey),
      payload: { message: { id: randomUUID(), senderGhii: `alice@${s.config.nodeId}`, recipientGhii: `bob@${R}`, body, subject: null, conversationId: randomUUID(), createdAt: new Date().toISOString() } },
    }))!;
    // R knows X from network 2. X was rebuilt and joined network 1 again; the hub of network 2 is away now.
    expect((await receiveRelayed(deps, await envelope(xOld, x2, 'hello'))).status).toBe(200);
    // While R is away, X writes four long messages and Q a short one; the hub of network 1 keeps them all,
    // and both senders are told so.
    for (let i = 0; i < 4; i++) expect(await holdEnvelope(h1.st, 'net1', R, await envelope(xNew, x1, '\u20ac'.repeat(190_000)))).toBe(true);
    const quiet = await envelope(q, q1, 'short');
    expect(await holdEnvelope(h1.st, 'net1', R, quiet)).toBe(true);
    // R is back: its rounds, five minutes apart (member.ts takeHeld), for a day.
    const seen: string[] = [];
    let tookQuiet = false;
    for (let round = 0; round < 288 && !tookQuiet; round++) {
      const batch = await heldFor(h1.st, 'net1', R);
      const done: string[] = [];
      for (const item of batch) {
        const out = await receiveRelayed(deps, item.envelope, { heldAt: Date.parse(item.held_at) });
        if (round === 0) seen.push(`${out.status} ${(out.body as { error?: { code?: string } }).error?.code ?? ''}`);
        if (out.status < 500) done.push(item.id);
        if (item.id === quiet.id) tookQuiet = out.status === 200;
      }
      await dropHeld(h1.st, 'net1', R, done);
      // Five minutes later: the once-a-minute rules have passed.
      const key = await r.st.getMemory(NETWORK_GAII, `nodekey.${X}`);
      const v = key!.value as { at: string; disputes?: Array<{ at: string }> };
      const before = new Date(Date.now() - 600_000).toISOString();
      await r.st.setMemory({ ...key!, value: { ...v, at: before, ...(v.disputes ? { disputes: v.disputes.map(d => ({ ...d, at: before })) } : {}) }, version: key!.version + 1 });
    }
    expect(tookQuiet, `the first round answered ${JSON.stringify(seen)}`).toBe(true);
  }, 120_000);
});
