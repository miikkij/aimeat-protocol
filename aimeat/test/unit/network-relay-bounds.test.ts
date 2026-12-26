/**
 * @file test/unit/network-relay-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The limits a relayed envelope meets (security review portion 47): what a hub keeps for a
 *   member that is away is bounded in bytes and for each sender, one sync carries no more than a member
 *   can read, a partner network's members are counted at the receiving hub, a download request meets the
 *   direct link as a message does, and a member runs from a hub's kept envelopes only the kinds a hub keeps.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-relay-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, afterAll, beforeAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
/** Every outbound request, answered 200; no network. */
const sent: string[] = [];
vi.mock('../../src/utils/peer-fetch-named.js', async () => ({ peerFetchNamed: (await import('../../src/utils/peer-fetch.js')).peerFetch }));
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: vi.fn(async (url: string) => { sent.push(url); return { ok: true, status: 200, json: { data: { ok: true } } }; }),
}));
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: vi.fn(async () => ({ valid: true })),
}));
const workSteps: unknown[] = [];
vi.mock('../../src/services/federation/work/receive.js', () => ({
  receiveWorkStep: vi.fn(async (_d: unknown, _w: unknown, step: unknown) => { workSteps.push(step); return { status: 200, body: { ok: true } }; }),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { encryptionBundle } from '../../src/auth/node-enc-key.js';
import { signNodeRequest } from '../../src/services/signed-node-request.js';
import { createNetwork, getHubNetwork, issueCredential, saveMembership, NETWORK_GAII, type Membership } from '../../src/services/federation/network/store.js';
import { defaultRoles, type SignedDocument } from '../../src/services/federation/network/documents.js';
import { AGREEMENT_KIND, putAgreement, type AgreementRecord, type NetworkAgreement } from '../../src/services/federation/network/agreement.js';
import { buildEnvelope } from '../../src/services/federation/network/internal/relay-envelope.js';
import { relayFromPartner } from '../../src/services/federation/network/relay-agreement.js';
import { receiveRelayed } from '../../src/services/federation/network/relay-receive.js';
import { memberGrantRefusal } from '../../src/services/federation/network/relay-attachments.js';
import { dropHeld, heldFor, holdEnvelope } from '../../src/services/federation/network/relay-hold.js';
import { takeInboundMessage } from '../../src/services/message/inbound-limits.js';

const KB = 1024; const MB = 1024 * KB;
const memory = () => createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
async function withKey() {
  const st = await memory();
  const kp = await generateKeyPair();
  await st.setNodeKey(kp.publicKey, kp.privateKey);
  return { st, kp };
}

describe('what a hub keeps for a member that is away', () => {
  const NET = 'netb';
  /** An envelope whose stored text is about `bytes` long. */
  const envelope = (from: string, bytes: number) => ({ id: randomUUID(), type: 'message', from_node: from, to_node: 'x', box: { ct: 'c'.repeat(bytes) } });
  const bytesKept = async (st: Storage, member: string) => (await st.listMemoryMeta(NETWORK_GAII, { prefix: `held.${member}.` })).reduce((n, r) => n + r.byteSize, 0);

  it('the designed use: a message of the longest text a person may write is kept and handed over', async () => {
    const { st, kp } = await withKey();
    // 200 000 characters of three bytes each, sealed as a real envelope is.
    const membership = { network: NET, hub: 'aimeat-hub-b', credential: { text: 'x'.repeat(2000), signature: 's' } } as unknown as Membership;
    const real = (await buildEnvelope(st, 'aimeat-long', {
      membership, type: 'message', toNode: 'aimeat-away', toBundle: await encryptionBundle('aimeat-away', kp.privateKey), payload: { message: { id: randomUUID(), body: '€'.repeat(200_000) } },
    }))!;
    expect(await holdEnvelope(st, NET, 'aimeat-away', real)).toBe(true);
    expect((await heldFor(st, NET, 'aimeat-away')).map(h => h.envelope)).toEqual([real]);
  });

  it('an envelope larger than any message is not kept', async () => {
    const st = await memory();
    expect(await holdEnvelope(st, NET, 'aimeat-away', envelope('aimeat-loud', 2 * MB))).toBe(false);
    expect(await bytesKept(st, 'aimeat-away')).toBe(0);
  });

  it('one sender fills at most 5 MB of a member\'s room, and another sender still gets in', async () => {
    const st = await memory();
    for (let i = 0; i < 12; i++) await holdEnvelope(st, NET, 'aimeat-away', envelope('aimeat-loud', 900 * KB));
    expect(await bytesKept(st, 'aimeat-away')).toBeLessThanOrEqual(5 * MB);
    expect(await holdEnvelope(st, NET, 'aimeat-away', envelope('aimeat-quiet', 10 * KB))).toBe(true);
  });

  it('all senders together fill at most 20 MB of it', async () => {
    const st = await memory();
    for (let s = 0; s < 6; s++) for (let i = 0; i < 5; i++) await holdEnvelope(st, NET, 'aimeat-away', envelope(`aimeat-sender-${s}`, 900 * KB));
    const kept = await bytesKept(st, 'aimeat-away');
    expect(kept).toBeGreaterThan(18 * MB);
    expect(kept).toBeLessThanOrEqual(20 * MB);
  });

  it('one sender keeps at most 20 MB at the hub over all members', async () => {
    const st = await memory();
    for (let m = 0; m < 8; m++) for (let i = 0; i < 5; i++) await holdEnvelope(st, NET, `aimeat-away-${m}`, envelope('aimeat-loud', 900 * KB));
    let sum = 0;
    for (let m = 0; m < 8; m++) sum += await bytesKept(st, `aimeat-away-${m}`);
    expect(sum).toBeLessThanOrEqual(20 * MB);
    expect(await holdEnvelope(st, NET, 'aimeat-away-7', envelope('aimeat-quiet', 10 * KB))).toBe(true);
  });

  it('envelopes that come at the same moment stay inside the room in bytes', async () => {
    const st = await memory();
    const out = await Promise.all(Array.from({ length: 12 }, () => holdEnvelope(st, NET, 'aimeat-away', envelope('aimeat-loud', 900 * KB))));
    expect(await bytesKept(st, 'aimeat-away')).toBeLessThanOrEqual(5 * MB);
    expect((await st.listMemoryMeta(NETWORK_GAII, { prefix: 'held.aimeat-away.' }))).toHaveLength(out.filter(Boolean).length);
    expect(out.filter(Boolean).length).toBeGreaterThan(0);
  });

  it('one sync carries what the member can read, oldest first, and the rest comes in the next ones', async () => {
    const st = await memory();
    const ids: string[] = [];
    for (let s = 0; s < 4; s++) for (let i = 0; i < 4; i++) {
      const e = envelope(`aimeat-sender-${s}`, 600 * KB);
      ids.push(e.id);
      expect(await holdEnvelope(st, NET, 'aimeat-away', e)).toBe(true);
    }
    const got: string[] = [];
    for (let round = 0; round < 16 && got.length < ids.length; round++) {
      const batch = await heldFor(st, NET, 'aimeat-away');
      expect(batch.length).toBeGreaterThan(0);
      // A member reads at most 4 MB of an answer (utils/peer-fetch.ts), and the rules and withdrawals are in it too.
      expect(JSON.stringify(batch).length).toBeLessThan(3 * MB);
      got.push(...batch.map(b => b.id));
      await dropHeld(st, NET, 'aimeat-away', batch.map(b => b.id));
    }
    expect([...got].sort()).toEqual([...ids].sort());
  });

  it('what was kept before the sizes were counted is still handed over', async () => {
    const st = await memory();
    const e = envelope('aimeat-quiet', KB);
    const at = new Date().toISOString();
    await st.setMemory({
      key: `held.aimeat-away.${e.id}`, ownerGaii: NETWORK_GAII, value: { id: e.id, network: NET, held_at: at, from_node: 'aimeat-quiet', text: JSON.stringify(e) },
      visibility: 'private', tags: ['federation-held'], ttlHours: 168, version: 1, createdAt: at, updatedAt: at,
    });
    expect((await heldFor(st, NET, 'aimeat-away')).map(h => h.id)).toEqual([e.id]);
    expect(await dropHeld(st, NET, 'aimeat-away', [e.id])).toBe(1);
  });
});

describe('envelopes from a partner network at the receiving hub', () => {
  const K = 'aimeat-bounds-hub-k'; const K2 = 'aimeat-bounds-hub-k2'; const W = 'aimeat-bounds-w'; const AGR = 'agr-relaybounds01';
  let k: Storage; let k2: Storage; let rec: AgreementRecord;
  const cfg = (nodeId: string) => ({ nodeId, baseUrl: `https://${nodeId}.test`, federationTimeoutMs: 1000 });
  const credentials = new Map<string, SignedDocument>();
  const memberOfPartner = async (node: string) => credentials.get(node) ?? credentials.set(node, (await issueCredential(k, cfg(K), 'neta', { nodeId: node, nodeUrl: `https://${node}.test`, publicKey: `k-${node}`, role: 'sisainen' })).credential).get(node)!;
  const pass = async (node: string) => {
    const envelope = { kind: 'aimeat.relayed/v1', type: 'message', id: randomUUID(), network: 'neta', hub: K, from_node: node, to_node: W, to_network: 'netb', to_hub: K2, agreement: AGR, sent_at: new Date().toISOString(), sender_credential: await memberOfPartner(node), box: {}, signature: 'x' };
    const out = await relayFromPartner({ storage: k2, config: cfg(K2) }, rec, { envelope });
    return out.ok ? out.status : out.code;
  };

  beforeAll(async () => {
    const a = await withKey(); k = a.st;
    const b = await withKey(); k2 = b.st;
    await createNetwork(k, cfg(K), { id: 'neta', name: 'A', createdBy: 'alice', roles: defaultRoles() });
    await createNetwork(k2, cfg(K2), { id: 'netb', name: 'B', createdBy: 'bob', roles: defaultRoles() });
    await issueCredential(k2, cfg(K2), 'netb', { nodeId: W, nodeUrl: `https://${W}.test`, publicKey: 'k-w', role: 'sisainen' });
    const valid_until = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const doc: NetworkAgreement = {
      kind: AGREEMENT_KIND, id: AGR, version: 1, valid_until, at: new Date().toISOString(),
      sides: [
        { network: 'neta', hub: K, hub_url: `https://${K}.test`, hub_key: a.kp.publicKey, hub_pq_key: null, map: { sisainen: 'sisainen' } },
        { network: 'netb', hub: K2, hub_url: `https://${K2}.test`, hub_key: b.kp.publicKey, hub_pq_key: null, map: { sisainen: 'sisainen' } },
      ],
    };
    const text = JSON.stringify(doc);
    const signed = { text, signatures: { [K]: { signature: await sign(a.kp.privateKey, text) }, [K2]: { signature: await sign(b.kp.privateKey, text) } } };
    rec = await putAgreement(k2, AGR, () => ({
      id: AGR, state: 'active', valid_until, signed, proposed_at: new Date().toISOString(), network: 'netb', outgoing: false,
      our_map: { sisainen: 'sisainen' }, their_map: { sisainen: 'sisainen' },
      partner: { network: 'neta', hub: K, hub_url: `https://${K}.test`, hub_key: a.kp.publicKey, hub_pq_key: null },
    }));
    // The counters count by the minute, and a busy machine takes longer than one for these envelopes.
    vi.useFakeTimers({ toFake: ['Date'] });
  }, 60_000);
  afterAll(() => { vi.useRealTimers(); });

  it('one member of the partner network passes 600 a minute, and another still gets through', async () => {
    const out: unknown[] = [];
    for (let i = 0; i < 601; i++) out.push(await pass('aimeat-loud'));
    expect(out.slice(0, 600).every(x => x === 200)).toBe(true);
    expect(out[600]).toBe('RATE_LIMITED');
    expect(await pass('aimeat-quiet')).toBe(200);
  }, 120_000);

  it('the partner network passes 3000 a minute in all', async () => {
    // 2300 of the agreement's count straight into the counter, the rest as envelopes; at most 601 of the
    // test above are in it too.
    for (let i = 0; i < 2300; i++) takeInboundMessage(`relay-partner:${AGR}`, 3000);
    let limited = 0;
    for (let i = 0; i <= 700 && !limited; i++) if (await pass(`aimeat-many-${i % 8}`) === 'RATE_LIMITED') limited = i;
    expect(limited, 'the envelopes that passed before the refusal').toBeGreaterThanOrEqual(99);
    // The network's own members have their own count, at their own hub (relay-hub.ts).
    expect((await getHubNetwork(k2, 'netb'))!.members).toHaveLength(1);
  }, 180_000);
});

describe('a node held to its direct link', () => {
  const HUB = 'aimeat-bounds-hub'; const R = 'aimeat-bounds-r'; const S = 'aimeat-bounds-s'; const NET = 'netr';
  let r: Storage; let s: Storage; let mR: Membership; let mS: Membership; let rPriv = ''; let sPub = '';
  const hubCfg = { nodeId: HUB, baseUrl: 'https://hub.test' };
  const config = { nodeId: R, baseUrl: 'https://r.test', federationTimeoutMs: 1000, federationUnvouchedNetworkTier: 'member' } as unknown as AimeatConfig;
  const row = (over: Partial<PeerInfo>): PeerInfo => ({
    nodeId: S, url: `https://${S}.test`, publicKey: sPub, status: 'active', addedAt: new Date().toISOString(), lastSeen: new Date().toISOString(), allowMessaging: true, allowRouting: true, tier: 'member', ...over,
  } as unknown as PeerInfo);

  beforeAll(async () => {
    const h = await withKey();
    const rr = await withKey(); r = rr.st; rPriv = rr.kp.privateKey;
    const ss = await withKey(); s = ss.st; sPub = ss.kp.publicKey;
    await createNetwork(h.st, hubCfg, { id: NET, name: 'R', createdBy: 'alice', roles: defaultRoles() });
    const join = async (node: string, publicKey: string): Promise<Membership> => {
      const out = await issueCredential(h.st, hubCfg, NET, { nodeId: node, nodeUrl: `https://${node}.test`, publicKey, role: 'sisainen' });
      const n = (await getHubNetwork(h.st, NET))!;
      return {
        network: NET, hub: HUB, hubUrl: 'https://hub.test', hubPublicKey: h.kp.publicKey, role: 'sisainen', serial: out.member.serial, expiresAt: out.member.expiresAt, credential: out.credential,
        rulesVersion: n.rulesVersion, rules: n.rules, revocationsVersion: n.revocationsVersion, revocations: n.revocations, joinedAt: new Date().toISOString(),
      };
    };
    mR = await join(R, rr.kp.publicKey);
    mS = await join(S, sPub);
    await saveMembership(r, mR);
    await r.createOwner({ name: 'bob', displayName: 'bob', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
  }, 60_000);

  /** S asks R for the download of a file of a message, as a member of the network both are in. */
  const askGrant = async (peers: Map<string, PeerInfo>) => {
    const body = { network: NET, hub: HUB, credential: mS.credential, message_id: randomUUID(), storage_key: 'file.pdf', owner_ghii: `bob@${R}`, recipient_ghii: `alice@${S}` };
    const fields = { network: body.network, message_id: body.message_id, storage_key: body.storage_key, owner_ghii: body.owner_ghii, recipient_ghii: body.recipient_ghii };
    const headers = await signNodeRequest(s, { nodeId: S }, R, fields);
    const out = await memberGrantRefusal(r, config, headers, body, peers);
    return out.ok ? 'ok' : out.code;
  };

  it('the designed use: a member with no direct link, and one with a live link, get their files', async () => {
    expect(await askGrant(new Map())).toBe('ok');
    expect(await askGrant(new Map([[S, row({})]]))).toBe('ok');
    expect(await askGrant(new Map([[S, row({ status: 'offline' })]])), 'only marked down').toBe('ok');
  });

  it('a node whose link the operator parked gets no download through the network', async () => {
    expect(await askGrant(new Map([[S, row({ status: 'suspended' })]]))).toBe('FORBIDDEN');
  });

  it('nor one whose messages are turned off', async () => {
    expect(await askGrant(new Map([[S, row({ allowMessaging: false })]]))).toBe('POLICY_DENIED');
  });

  const envelopeOf = async (type: 'message' | 'work') => {
    const message = { id: randomUUID(), senderGhii: `alice@${S}`, recipientGhii: `bob@${R}`, body: 'hello', subject: null, conversationId: randomUUID(), createdAt: new Date().toISOString() };
    return buildEnvelope(s, S, { membership: mS, type, toNode: R, toBundle: await encryptionBundle(R, rPriv), payload: type === 'work' ? { step: { kind: 'request', id: 'w1' } } : { message } });
  };

  it('a step of work is run when it arrives, never from what a hub kept', async () => {
    const deps = { config, storage: r, peers: new Map<string, PeerInfo>() };
    expect((await receiveRelayed(deps, await envelopeOf('work'))).status).toBe(200);
    expect(workSteps).toHaveLength(1);
    const late = await receiveRelayed(deps, await envelopeOf('work'), { heldAt: Date.now() });
    expect({ status: late.status, code: (late.body as { error?: { code?: string } }).error?.code }).toEqual({ status: 400, code: 'NOT_A_KEPT_KIND' });
    expect(workSteps).toHaveLength(1);
    expect((await receiveRelayed(deps, await envelopeOf('message'), { heldAt: Date.now() })).status).toBe(200);
  });
});
