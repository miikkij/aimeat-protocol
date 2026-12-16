/**
 * @file test/unit/publication-chain.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The use-right credential chain of a publication (federation phase E,
 *   services/federation/publications/documents.ts): the publisher's link and two narrowings verify; a
 *   revoked or ended link anywhere, a wider narrowing, a narrowing of a credential that may not be
 *   narrowed, a narrowing the publication turned off, and a link signed by someone else are each refused;
 *   the audience test takes a change for every dimension it names.
 * @usage pnpm exec vitest run test/unit/publication-chain.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-17 — A narrowing that adds an audience dimension is refused, and every link carries the
 *     dimensions of the one above it (change-prover run on phase E).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase E).
 */
import { describe, it, expect } from 'vitest';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { deriveNodeMlDsaKey } from '../../src/auth/node-pq-key.js';
import { signDocument } from '../../src/services/federation/network/documents.js';
import { USE_RIGHT_KIND, audienceMatches, verifyChain, type UseRight } from '../../src/services/federation/publications/documents.js';

type Key = { publicKey: string; privateKey: string };
const signer = (k: Key) => ({ getNodeKey: async () => k }) as never;
const day = 86_400_000;
/** One end for every link, so a narrowing never lasts a millisecond longer than the link above it. */
const END = new Date(Date.now() + 30 * day).toISOString();

function doc(over: Partial<UseRight> & Pick<UseRight, 'serial' | 'holder'>): UseRight {
  return {
    kind: USE_RIGHT_KIND, publisher: 'pubnode', owner: 'alice', publications: ['manual'], tags: { tier: ['gold'], lang: ['pt-PT', 'fi'], devices: ['17', '18'] },
    may_send: ['feedback'], may_narrow: true, issued_at: new Date().toISOString(), expires_at: END, ...over,
  };
}

async function setup() {
  const pub = await generateKeyPair();
  const a = await generateKeyPair();
  const r = await generateKeyPair();
  const s = await generateKeyPair();
  const keys = { publicKey: pub.publicKey, pqPublicKey: deriveNodeMlDsaKey(pub.privateKey).publicKey };
  const root = await signDocument(signer(pub), doc({ serial: 'root', holder: { key: a.publicKey, pq_key: deriveNodeMlDsaKey(a.privateKey).publicKey, node: 'anode', label: 'A' } }));
  const mid = await signDocument(signer(a), doc({ serial: 'mid', parent: 'root', holder: { key: r.publicKey, node: 'rnode', label: 'R' }, tags: { tier: ['gold'], lang: ['pt-PT'], devices: ['17', '18'] } }));
  const leaf = await signDocument(signer(r), doc({ serial: 'leaf', parent: 'mid', holder: { key: s.publicKey }, tags: { tier: ['gold'], lang: ['pt-PT'], devices: ['17'] }, may_narrow: false }));
  return { pub, a, r, s, keys, root: root!, mid: mid!, leaf: leaf! };
}
const ctx = (keys: { publicKey: string; pqPublicKey: string }, over: { revoked?: string[]; narrowing?: boolean } = {}) =>
  ({ publisher: 'pubnode', keys, revoked: new Set(over.revoked ?? []), narrowing: over.narrowing ?? true });

describe('a use-right credential chain', () => {
  it('the publisher\'s link and two narrowings verify, and name who passed it on', async () => {
    const t = await setup();
    const c = await verifyChain([t.root, t.mid, t.leaf], ctx(t.keys));
    expect(c.ok).toBe(true);
    if (c.ok) {
      expect(c.serials).toEqual(['root', 'mid', 'leaf']);
      expect(c.via).toEqual(['A', 'R']);
      expect(c.leaf.tags.devices).toEqual(['17']);
    }
  });

  it('a revoked link in the middle ends the leaf', async () => {
    const t = await setup();
    const c = await verifyChain([t.root, t.mid, t.leaf], ctx(t.keys, { revoked: ['mid'] }));
    expect(c.ok ? 'ok' : c.code).toBe('CREDENTIAL_REVOKED');
  });

  it('a chain is refused when the publication turned narrowing off', async () => {
    const t = await setup();
    const c = await verifyChain([t.root, t.mid], ctx(t.keys, { narrowing: false }));
    expect(c.ok ? 'ok' : c.code).toBe('NARROWING_OFF');
    expect((await verifyChain([t.root], ctx(t.keys, { narrowing: false }))).ok).toBe(true);
  });

  it('a wider narrowing, a narrowing of a credential that may not narrow, and a longer one are refused', async () => {
    const t = await setup();
    const wider = await signDocument(signer(t.a), doc({ serial: 'w', parent: 'root', holder: { key: t.r.publicKey }, tags: { tier: ['gold'], lang: ['de'], devices: ['17'] } }));
    expect((await verifyChain([t.root, wider], ctx(t.keys))) as { code?: string }).toMatchObject({ code: 'NARROWING_WIDER' });
    // A dimension the link above does not have would show the child changes the link above never sees.
    const added = await signDocument(signer(t.a), doc({ serial: 'a', parent: 'root', holder: { key: t.r.publicKey }, tags: { tier: ['gold'], lang: ['fi'], devices: ['17'], region: ['BR'] } }));
    expect((await verifyChain([t.root, added], ctx(t.keys))) as { code?: string }).toMatchObject({ code: 'NARROWING_WIDER' });
    const longer = await signDocument(signer(t.a), doc({ serial: 'l', parent: 'root', holder: { key: t.r.publicKey }, expires_at: new Date(Date.now() + 90 * day).toISOString() }));
    expect((await verifyChain([t.root, longer], ctx(t.keys))) as { code?: string }).toMatchObject({ code: 'NARROWING_WIDER' });
    const beyond = await signDocument(signer(t.s), doc({ serial: 'b', parent: 'leaf', holder: { key: t.a.publicKey }, tags: { tier: ['gold'], lang: ['pt-PT'], devices: ['17'] } }));
    expect((await verifyChain([t.root, t.mid, t.leaf, beyond], ctx(t.keys))) as { code?: string }).toMatchObject({ code: 'NARROWING_WIDER' });
  });

  it('a narrowing signed by someone other than the holder above it is refused', async () => {
    const t = await setup();
    const forged = await signDocument(signer(t.s), doc({ serial: 'f', parent: 'root', holder: { key: t.s.publicKey }, tags: { tier: ['gold'], lang: ['pt-PT'], devices: ['17'] } }));
    expect((await verifyChain([t.root, forged], ctx(t.keys))) as { code?: string }).toMatchObject({ code: 'INVALID_CREDENTIAL' });
    const other = await generateKeyPair();
    const otherKeys = { publicKey: other.publicKey, pqPublicKey: deriveNodeMlDsaKey(other.privateKey).publicKey };
    expect((await verifyChain([t.root], ctx(otherKeys))) as { code?: string }).toMatchObject({ code: 'INVALID_CREDENTIAL' });
  });

  it('an ended link is refused', async () => {
    const t = await setup();
    const ended = await signDocument(signer(t.pub), doc({ serial: 'e', holder: { key: t.a.publicKey }, expires_at: new Date(Date.now() - 1000).toISOString() }));
    expect((await verifyChain([ended], ctx(t.keys))) as { code?: string }).toMatchObject({ code: 'CREDENTIAL_EXPIRED' });
  });
});

describe('the audience test', () => {
  it('takes a change for every dimension it names, and one with no audience for everyone', () => {
    const tags = { tier: ['gold'], lang: ['pt-PT', 'fi'] };
    expect(audienceMatches(undefined, tags)).toBe(true);
    expect(audienceMatches({ lang: ['pt-PT'] }, tags)).toBe(true);
    expect(audienceMatches({ lang: ['de'] }, tags)).toBe(false);
    expect(audienceMatches({ tier: ['gold'], devices: ['17'] }, tags)).toBe(false);
  });
});
