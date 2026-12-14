/**
 * @file test/unit/network-agreement-freeze.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A member's relations across a network agreement (federation phase 4, 4.4, W11;
 *   services/federation/network/agreement-member.ts syncAgreementLinks): when the partner network's
 *   withdrawals this member holds are more than 24 hours old, the relation is frozen; when they are
 *   fresh again it comes back; a credential the partner withdrew drops it for good. An agreement whose
 *   text was changed after the hubs signed it, or that names another key for this member's hub, is
 *   not one the member uses.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-agreement-freeze.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.4).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { loadConfig } from '../../src/config.js';
import { RULES_KIND, REVOCATIONS_KIND, type SignedDocument } from '../../src/services/federation/network/documents.js';
import { AGREEMENT_KIND, type NetworkAgreement } from '../../src/services/federation/network/agreement.js';
import { saveMembership, getMembership, updateMembershipDocuments, type Membership } from '../../src/services/federation/network/store.js';
import { syncAgreementLinks, usableAgreements } from '../../src/services/federation/network/agreement-member.js';

const PATH = `./test/.network-agreement-freeze-${process.pid}.db`;
const ME = 'aimeat-unit-agr-h';
const HUB_A = 'aimeat-unit-agr-hub-a';
const HUB_B = 'aimeat-unit-agr-hub-b';
const PARTNER_MEMBER = 'aimeat-unit-agr-w';
let storage: Storage;
let hubA: { publicKey: string; privateKey: string };
let hubB: { publicKey: string; privateKey: string };
const peers = new Map<string, PeerInfo>();
const deps = () => ({ storage, config: { ...loadConfig({}).config, nodeId: ME, federationTimeoutMs: 100 }, peers });
const signed = async (key: { privateKey: string }, doc: unknown): Promise<SignedDocument> => { const text = JSON.stringify(doc); return { text, signature: await sign(key.privateKey, text) }; };
const ref = { network: 'neta', hub: HUB_A };

async function agreementDoc(over: Partial<NetworkAgreement> = {}) {
  const doc: NetworkAgreement = {
    kind: AGREEMENT_KIND, id: 'agr-unitfreeze01', version: 1, valid_until: new Date(Date.now() + 30 * 86_400_000).toISOString(), at: new Date().toISOString(),
    sides: [
      // Unreachable addresses: the round fetches nothing, and what the member holds decides.
      { network: 'neta', hub: HUB_A, hub_url: 'http://127.0.0.1:9', hub_key: hubA.publicKey, hub_pq_key: null, map: { insinoori: 'sisainen' } },
      { network: 'netb', hub: HUB_B, hub_url: 'http://127.0.0.1:9', hub_key: hubB.publicKey, hub_pq_key: null, map: { sisainen: 'insinoori' } },
    ],
    ...over,
  };
  const text = JSON.stringify(doc);
  return { text, signatures: { [HUB_A]: { signature: await sign(hubA.privateKey, text) }, [HUB_B]: { signature: await sign(hubB.privateKey, text) } } };
}

const revocations = async (serials: string[], version: number) => signed(hubB, { kind: REVOCATIONS_KIND, network: 'netb', hub: HUB_B, version, issued_at: new Date().toISOString(), serials });
const conn = async () => (await getMembership(storage, 'neta', HUB_A))!.connections!.find(c => c.nodeId === PARTNER_MEMBER)!;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: PATH });
  hubA = await generateKeyPair();
  hubB = await generateKeyPair();
  const rules = await signed(hubA, {
    kind: RULES_KIND, network: 'neta', hub: HUB_A, hub_url: 'http://127.0.0.1:9', name: 'A', version: 1, issued_at: new Date().toISOString(),
    roles: [{ id: 'sisainen', name: 'Internal', tier: 'member', flags: { allowMessaging: true }, ttl_days: 30, connects_to: '*' }],
  });
  const now = new Date().toISOString();
  const m: Membership = {
    network: 'neta', hub: HUB_A, hubUrl: 'http://127.0.0.1:9', hubPublicKey: hubA.publicKey, role: 'sisainen', serial: 's-me',
    expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(), credential: { text: '{}', signature: 'x' }, rulesVersion: 1, rules, revocationsVersion: 0, joinedAt: now,
    agreements: [{ id: 'agr-unitfreeze01', signed: await agreementDoc() }],
    connections: [{ nodeId: PARTNER_MEMBER, role: 'sisainen', partnerRole: 'insinoori', agreement: 'agr-unitfreeze01', serial: 's-w', expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(), at: now, madeByNetwork: true }],
  };
  await saveMembership(storage, m);
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const x of ['', '-wal', '-shm']) if (existsSync(PATH + x)) { try { rmSync(PATH + x); } catch { /* scratch */ } }
});

describe('relations across an agreement', () => {
  it('use only an agreement both hubs signed as it is, under the key this member holds for its hub', async () => {
    const m = (await getMembership(storage, 'neta', HUB_A))!;
    expect((await usableAgreements(m)).map(a => a.id)).toEqual(['agr-unitfreeze01']);
    const good = await agreementDoc();
    const tampered = { ...good, text: good.text.replace('"insinoori":"sisainen"', '"insinoori":"johtaja"') };
    expect(await usableAgreements({ ...m, agreements: [{ id: 'agr-unitfreeze01', signed: tampered }] })).toEqual([]);
    expect(await usableAgreements({ ...m, hubPublicKey: hubB.publicKey })).toEqual([]);
  });

  it('freeze when the partner\'s withdrawals are over 24 hours old, and come back when they are fresh', async () => {
    const old = new Date(Date.now() - 25 * 60 * 60_000).toISOString();
    await updateMembershipDocuments(storage, ref, { partnerRevocations: { id: 'agr-unitfreeze01', signed: await revocations([], 1), version: 1, at: old } });
    await syncAgreementLinks(deps());
    expect((await conn()).droppedWhy).toBe('frozen');
    await updateMembershipDocuments(storage, ref, { partnerRevocations: { id: 'agr-unitfreeze01', signed: await revocations([], 2), version: 2, at: new Date().toISOString() } });
    await syncAgreementLinks(deps());
    const back = await conn();
    expect(back.droppedAt).toBeUndefined();
    expect(back.droppedWhy).toBeUndefined();
  });

  it('drop for good a relation whose credential the partner withdrew', async () => {
    await updateMembershipDocuments(storage, ref, { partnerRevocations: { id: 'agr-unitfreeze01', signed: await revocations(['s-w'], 3), version: 3, at: new Date().toISOString() } });
    await syncAgreementLinks(deps());
    expect((await conn()).droppedWhy).toBe('revoked');
    await updateMembershipDocuments(storage, ref, { partnerRevocations: { id: 'agr-unitfreeze01', signed: await revocations([], 4), version: 4, at: new Date().toISOString() } });
    await syncAgreementLinks(deps());
    expect((await conn()).droppedWhy).toBe('revoked');
  });
});
