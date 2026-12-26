/**
 * @file test/unit/federation-relay-across-prover.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Found by the change-prover run of federation phase 5.2, and kept as its regression test: a
 *   member that its hub admitted again with another role sent across an agreement under the role of its
 *   earlier, revoked credential, because hub K passed the envelope without tying the credential in it to the
 *   member's live entry (relayAcross) and the partner hub K2 maps the role the envelope's credential names
 *   (relayFromPartner). Hub K now refuses it with CREDENTIAL_NOT_HELD (relay-hub.ts carriesHeldCredential).
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-relay-across-prover.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-15 — The refusal is asserted by its code, CREDENTIAL_NOT_HELD, now that the hub holds it.
 *   v1.0.0 — 2026-12-15 — Initial (change-prover run).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** Every outbound hub request is captured here and answered 200; no network. */
const sent: Array<{ url: string; body: unknown }> = [];
vi.mock('../../src/utils/peer-fetch-named.js', async () => ({ peerFetchNamed: (await import('../../src/utils/peer-fetch.js')).peerFetch }));
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: vi.fn(async (url: string, init: { body?: string }) => {
    sent.push({ url, body: init.body ? JSON.parse(init.body) : null });
    return { ok: true, status: 200, json: { data: { ok: true } } };
  }),
}));
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: vi.fn(async () => ({ valid: true })),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { encryptionBundle } from '../../src/auth/node-enc-key.js';
import { createNetwork, issueCredential, saveMembership, getHubNetwork, type HubMember, type Membership } from '../../src/services/federation/network/store.js';
import { defaultRoles, type SignedDocument } from '../../src/services/federation/network/documents.js';
import { AGREEMENT_KIND, putAgreement, type AgreementRecord, type NetworkAgreement } from '../../src/services/federation/network/agreement.js';
import { buildEnvelope, openEnvelope } from '../../src/services/federation/network/internal/relay-envelope.js';
import { relayAcross, relayFromPartner } from '../../src/services/federation/network/relay-agreement.js';

const tag = `${process.pid}`;
const paths = { k: `./test/.relay-across-k-${tag}.db`, k2: `./test/.relay-across-k2-${tag}.db`, w: `./test/.relay-across-w-${tag}.db`, a: `./test/.relay-across-a-${tag}.db` };
const K = 'aimeat-across-hub-k';
const K2 = 'aimeat-across-hub-k2';
const A = 'aimeat-across-a';
const W = 'aimeat-across-w';
const AGR = 'agr-acrossprover01';
let k: Storage; let k2: Storage; let w: Storage; let a: Storage;
let kKey: { publicKey: string; privateKey: string };
let k2Key: { publicKey: string; privateKey: string };
let wPriv = '';
let oldCred: SignedDocument; let liveCred: SignedDocument; let liveA: HubMember;
let recK: AgreementRecord; let recK2: AgreementRecord;

const cfg = (nodeId: string) => ({ nodeId, baseUrl: `https://${nodeId}.test`, federationTimeoutMs: 1000 });

async function withKey(path: string) {
  const st = await createStorage({ provider: 'sqlite', sqlitePath: path });
  const kp = await generateKeyPair();
  await st.setNodeKey(kp.publicKey, kp.privateKey);
  return { st, kp };
}

beforeAll(async () => {
  const kk = await withKey(paths.k); k = kk.st; kKey = kk.kp;
  const kk2 = await withKey(paths.k2); k2 = kk2.st; k2Key = kk2.kp;
  const ww = await withKey(paths.w); w = ww.st; wPriv = ww.kp.privateKey;
  const aa = await withKey(paths.a); a = aa.st;

  // Network N1 (neta) on hub K: A admitted as sisainen, then admitted again as lahettilas (its first credential revoked).
  await createNetwork(k, cfg(K), { id: 'neta', name: 'A', createdBy: 'alice', roles: defaultRoles() });
  const heldRevocations = (await getHubNetwork(k, 'neta'))!.revocations;
  oldCred = (await issueCredential(k, cfg(K), 'neta', { nodeId: A, nodeUrl: `https://${A}.test`, publicKey: aa.kp.publicKey, role: 'sisainen' })).credential;
  const again = await issueCredential(k, cfg(K), 'neta', { nodeId: A, nodeUrl: `https://${A}.test`, publicKey: aa.kp.publicKey, role: 'lahettilas' });
  liveCred = again.credential; liveA = again.member;

  // Network N2 (netb) on hub K2: W as sisainen.
  await createNetwork(k2, cfg(K2), { id: 'netb', name: 'B', createdBy: 'bob', roles: defaultRoles() });
  const wIssued = await issueCredential(k2, cfg(K2), 'netb', { nodeId: W, nodeUrl: `https://${W}.test`, publicKey: ww.kp.publicKey, role: 'sisainen' });
  const n2 = (await getHubNetwork(k2, 'netb'))!;

  // The agreement: N2's side gives a sisainen of N1 the role sisainen, and a lahettilas of N1 nothing.
  const valid_until = new Date(Date.now() + 30 * 86_400_000).toISOString();
  const doc: NetworkAgreement = {
    kind: AGREEMENT_KIND, id: AGR, version: 1, valid_until, at: new Date().toISOString(),
    sides: [
      { network: 'neta', hub: K, hub_url: `https://${K}.test`, hub_key: kKey.publicKey, hub_pq_key: null, map: { sisainen: 'sisainen' } },
      { network: 'netb', hub: K2, hub_url: `https://${K2}.test`, hub_key: k2Key.publicKey, hub_pq_key: null, map: { sisainen: 'sisainen' } },
    ],
  };
  const text = JSON.stringify(doc);
  const signed = { text, signatures: { [K]: { signature: await sign(kKey.privateKey, text) }, [K2]: { signature: await sign(k2Key.privateKey, text) } } };
  const base = { id: AGR, state: 'active' as const, valid_until, signed, proposed_at: new Date().toISOString() };
  recK = await putAgreement(k, AGR, () => ({ ...base, network: 'neta', outgoing: true, our_map: { sisainen: 'sisainen' }, their_map: { sisainen: 'sisainen' },
    partner: { network: 'netb', hub: K2, hub_url: `https://${K2}.test`, hub_key: k2Key.publicKey, hub_pq_key: null } }));
  recK2 = await putAgreement(k2, AGR, () => ({ ...base, network: 'netb', outgoing: false, our_map: { sisainen: 'sisainen' }, their_map: { sisainen: 'sisainen' },
    partner: { network: 'neta', hub: K, hub_url: `https://${K}.test`, hub_key: kKey.publicKey, hub_pq_key: null } }));

  // W holds the agreement and N1's withdrawals as fetched two minutes ago (one sync round of 5 min; W11 freezes after 24 h).
  const m: Membership = {
    network: 'netb', hub: K2, hubUrl: `https://${K2}.test`, hubPublicKey: k2Key.publicKey, role: 'sisainen', serial: wIssued.member.serial,
    expiresAt: wIssued.member.expiresAt, credential: wIssued.credential, rulesVersion: n2.rulesVersion, rules: n2.rules,
    revocationsVersion: n2.revocationsVersion, revocations: n2.revocations, joinedAt: new Date().toISOString(),
    agreements: [{ id: AGR, signed }],
    partnerRevocations: { [AGR]: { signed: heldRevocations, version: 1, at: new Date(Date.now() - 120_000).toISOString() } },
  };
  await saveMembership(w, m);
}, 60_000);

afterAll(async () => {
  for (const st of [k, k2, w, a]) await (st as unknown as { close?: () => void | Promise<void> })?.close?.();
  for (const p of Object.values(paths)) for (const x of ['', '-wal', '-shm']) if (existsSync(p + x)) { try { rmSync(p + x); } catch { /* scratch */ } }
});

async function envelopeWith(credential: SignedDocument) {
  const membership = { network: 'neta', hub: K, credential } as unknown as Membership;
  const message = { id: randomUUID(), senderGhii: `alice@${A}`, recipientGhii: `bob@${W}`, body: 'hello', subject: null, conversationId: randomUUID(), createdAt: new Date().toISOString() };
  return (await buildEnvelope(a, A, { membership, type: 'message', toNode: W, toBundle: await encryptionBundle(W, wPriv), payload: { message }, across: { network: 'netb', hub: K2, agreement: AGR } }))!;
}

/** K passes the envelope (relayAcross), K2 takes what K sent (relayFromPartner); answers what reached W. */
async function throughBothHubs(credential: SignedDocument) {
  sent.length = 0;
  const n1 = (await getHubNetwork(k, 'neta'))!;
  const envelope = await envelopeWith(credential);
  const atK = await relayAcross({ storage: k, config: cfg(K) }, n1, liveA, envelope);
  const toK2 = sent.find(s => s.url.endsWith('/v1/federation/agreements/relay'));
  if (!atK.ok || !toK2) return { kPassed: false, k2Posted: false, wOpened: false, code: atK.ok ? 'not sent' : atK.code };
  const atK2 = await relayFromPartner({ storage: k2, config: cfg(K2) }, recK2, toK2.body as Record<string, unknown>);
  const toW = sent.find(s => s.url.endsWith('/v1/federation/relayed'));
  if (!atK2.ok || !toW) return { kPassed: true, k2Posted: false, wOpened: false, code: atK2.ok ? 'not posted' : atK2.code };
  const atW = await openEnvelope({ storage: w, nodeId: W, config: {} }, (toW.body as { envelope: unknown }).envelope);
  return { kPassed: true, k2Posted: true, wOpened: atW.ok, code: atW.ok ? 'opened' : atW.code };
}

describe('a member admitted again with another role, across an agreement', () => {
  it('control: with its live credential (lahettilas, which the map gives nothing) the partner hub refuses', async () => {
    expect(recK.state).toBe('active');
    const out = await throughBothHubs(liveCred);
    expect(out).toEqual({ kPassed: true, k2Posted: false, wOpened: false, code: 'MEMBER_NOT_FOUND' });
  });

  it('with its earlier, revoked credential (sisainen) the hubs refuse it as they refuse its live role', async () => {
    const out = await throughBothHubs(oldCred);
    expect(out).toEqual({ kPassed: false, k2Posted: false, wOpened: false, code: 'CREDENTIAL_NOT_HELD' });
  });
});
