/**
 * @file test/unit/federation-network-documents.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The documents a network's hub signs, read as a member reads them
 *   (services/federation/network/documents.ts): the signature covers the exact text and the hub's
 *   post-quantum signature is required once its key is held; a credential is live only for its own
 *   network and hub, before its expiry, off the revocation list and of a role the rules still have;
 *   and the relation two members get is the lower tier of their roles with the flags both allow,
 *   never more than that tier allows, and none when a role does not connect to the other.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-network-documents.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { deriveNodeMlDsaKey } from '../../src/auth/node-pq-key.js';
import {
  MEMBERSHIP_KIND, RULES_KIND, checkMembership, defaultRoles, readSignedDocument, relationBetween, signDocument,
  type MembershipCredential, type NetworkRules,
} from '../../src/services/federation/network/documents.js';

let hub: { publicKey: string; privateKey: string };
const storage = { getNodeKey: async () => hub } as never;

const rules = (roles = defaultRoles()): NetworkRules => ({
  kind: RULES_KIND, network: 'acme', hub: 'aimeat-hub', hub_url: 'https://hub.test', name: 'Acme', version: 1, issued_at: new Date().toISOString(), roles,
});
const credential = (over: Partial<MembershipCredential> = {}): MembershipCredential => ({
  kind: MEMBERSHIP_KIND, network: 'acme', hub: 'aimeat-hub', node_id: 'aimeat-a', node_url: 'https://a.test', public_key: 'k',
  role: 'sisainen', tags: [], serial: 's1', rules_version: 1, issued_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + 86_400_000).toISOString(), ...over,
});

beforeAll(async () => {
  hub = await generateKeyPair();
  await initNodeKeys(hub.publicKey, hub.privateKey);
});

describe('a signed network document is read only as the hub signed it', () => {
  it('reads a document the hub signed, with its post-quantum signature checked when the key is held', async () => {
    const signed = await signDocument(storage, rules());
    expect(signed?.pq_signature).toBeTruthy();
    const read = await readSignedDocument<NetworkRules>(signed, RULES_KIND, { publicKey: hub.publicKey, pqPublicKey: deriveNodeMlDsaKey(hub.privateKey).publicKey });
    expect(read.ok && read.document.network).toBe('acme');
  });

  it('refuses a changed text, another kind, another key and a missing post-quantum signature', async () => {
    const signed = (await signDocument(storage, rules()))!;
    const keys = { publicKey: hub.publicKey };
    const changed = await readSignedDocument({ ...signed, text: signed.text.replace('Acme', 'Evil') }, RULES_KIND, keys);
    expect(!changed.ok && changed.code).toBe('INVALID_SIGNATURE');
    const otherKind = await readSignedDocument(signed, MEMBERSHIP_KIND, keys);
    expect(!otherKind.ok && otherKind.code).toBe('VALIDATION_ERROR');
    const stranger = await generateKeyPair();
    const otherKey = await readSignedDocument(signed, RULES_KIND, { publicKey: stranger.publicKey });
    expect(!otherKey.ok && otherKey.code).toBe('INVALID_SIGNATURE');
    const noPq = await readSignedDocument({ text: signed.text, signature: signed.signature }, RULES_KIND, { publicKey: hub.publicKey, pqPublicKey: deriveNodeMlDsaKey(hub.privateKey).publicKey });
    expect(!noPq.ok && noPq.code).toBe('INVALID_SIGNATURE');
  });
});

describe('a membership credential is live only in its own network, in time, unrevoked and of a known role', () => {
  const ctx = { network: 'acme', hub: 'aimeat-hub', rules: rules() };
  it('takes a live credential and names its role', () => {
    const live = checkMembership(credential(), ctx);
    expect(live.ok && live.role.id).toBe('sisainen');
  });
  it('refuses another network, another hub, an expired one, a revoked one and an unknown role', () => {
    expect(checkMembership(credential({ network: 'other' }), ctx)).toMatchObject({ ok: false, code: 'NOT_A_MEMBER' });
    expect(checkMembership(credential({ hub: 'aimeat-other' }), ctx)).toMatchObject({ ok: false, code: 'NOT_A_MEMBER' });
    expect(checkMembership(credential({ expires_at: new Date(Date.now() - 1000).toISOString() }), ctx)).toMatchObject({ ok: false, code: 'MEMBERSHIP_EXPIRED' });
    const revocations = { kind: 'aimeat.network-revocations/v1' as const, network: 'acme', hub: 'aimeat-hub', version: 2, issued_at: '', serials: ['s1'] };
    expect(checkMembership(credential(), { ...ctx, revocations })).toMatchObject({ ok: false, code: 'MEMBERSHIP_REVOKED' });
    expect(checkMembership(credential({ role: 'gone' }), ctx)).toMatchObject({ ok: false, code: 'ROLE_UNKNOWN' });
  });
});

describe('the relation two members get is what both roles allow, held to the lower tier', () => {
  it('internal and partner get member tier with the partner\'s flags only', () => {
    const r = relationBetween(rules(), 'sisainen', 'kumppani');
    expect(r?.tier).toBe('member');
    expect(r?.flags.replicateMemory).toBe(false);
    expect(r?.flags.allowMessaging).toBe(true);
    expect(r?.flags.allowFederatedAuth).toBe(false);
  });
  it('a visiting role holds the relation to visiting, and an ambassador to contact', () => {
    expect(relationBetween(rules(), 'sisainen', 'ulkopuolinen')?.tier).toBe('visiting');
    const c = relationBetween(rules(), 'sisainen', 'lahettilas');
    expect(c?.tier).toBe('contact');
    expect(c?.flags.peerMode).toBe('private');
    expect(c?.flags.shareCatalogue).toBe(false);
  });
  it('roles that do not connect to each other get no relation', () => {
    expect(relationBetween(rules(), 'kumppani', 'asiakas')).toBeNull();
    expect(relationBetween(rules(), 'sisainen', 'nobody')).toBeNull();
  });
  it('a role cannot lift a flag above its tier: replication asked of a visiting role stays off', () => {
    const roles = defaultRoles().map(r => (r.id === 'ulkopuolinen' ? { ...r, flags: { ...r.flags, replicateMemory: true, allowRouting: true } } : r));
    const r = relationBetween(rules(roles), 'sisainen', 'ulkopuolinen');
    expect(r?.flags.replicateMemory).toBe(false);
    expect(r?.flags.allowRouting).toBe(false);
  });
});
