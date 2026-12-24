/**
 * @file test/unit/publication-holder-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A publisher's node and the holders of its credentials (security review portion 47):
 *   the publisher's revocations stay whatever holders revoke, limits hold for everybody below one
 *   partner together and never stop the partner itself, the post-quantum signature is asked of a holder
 *   that has sent it, a caller without a credential learns nothing of what is published, and a long
 *   stream arrives in parts.
 * @structure revocations · limits below one partner · ML-DSA-65 · the gate's answers · a long stream
 * @usage node node_modules/vitest/vitest.mjs run test/unit/publication-holder-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { net, newNode, deps, issue, narrow, ask, gateCode, holderRequest, docOf, FOL, PUB, PUB_URL, type Answer, type Key, type Node } from './publication-harness.js';

vi.mock('../../src/utils/url-validator.js', async orig => ({
  ...await orig<typeof import('../../src/utils/url-validator.js')>(),
  safeFetch: (url: string, init: never) => net.fetch(url, init),
  validateOutboundUrl: async () => ({ valid: true }),
}));

import { generateKeyPair } from '../../src/auth/keypair.js';
import { deriveNodeMlDsaKey, mlDsaSign } from '../../src/auth/node-pq-key.js';
import { pqRequestMessage, setRequestSigningKey } from '../../src/auth/pq-request.js';
import { requestContext } from '../../src/utils/request-context.js';
import { createPublication, postChange, revokeCredential, feedbackUpdate, listPublications } from '../../src/services/federation/publications/publisher.js';
import {
  ackOp, changesOp, holderGate, notifyOp, revokeNarrowedOp, sendFeedbackOp, type HolderCtx,
} from '../../src/services/federation/publications/holder-ops.js';
import { pullOp, readFollowed, type FollowRecord } from '../../src/services/federation/publications/follower.js';
import { PUB_GAII, keys, readFeedback, readFollowers, readPublication, changePublication } from '../../src/services/federation/publications/store.js';
import { readSignedDocument, type SignedDocument } from '../../src/services/federation/network/documents.js';
import { CHANGES_KIND, type UseRight } from '../../src/services/federation/publications/documents.js';

const o = 'alice';
let pub: Node;
beforeEach(async () => {
  net.reset();
  setRequestSigningKey(null, FOL);
  pub = await newNode();
  await createPublication(deps(pub), o, { id: 'manual', title: 'M', narrowing: true });
});
const as = (v: unknown) => v as Answer;
/** What a holder of `chain` may do, without a request for each: the operations read only the context. */
const ctxBelow = async (base: HolderCtx, n: number): Promise<HolderCtx> =>
  ({ ...base, serials: [base.serials[0]!, `below-${n}`], leaf: { ...base.leaf, serial: `below-${n}` }, holder: `key:below${n}`, via: ['Partner A'], pub: (await readPublication(pub.storage, o, 'manual'))! });

describe('revocations', () => {
  it('the publisher\'s own revocation holds however many a holder makes', async () => {
    const X = await generateKeyPair(); const A = await generateKeyPair(); const B = await generateKeyPair();
    const x = await issue(pub, o, X);
    const a = await issue(pub, o, A, { may_narrow: true });
    await revokeCredential(deps(pub), o, 'manual', docOf(x[0]!).serial);
    // The list as 4999 revocations by a holder leave it on a version that keeps both in one list.
    await changePublication(pub.storage, o, 'manual', cur => ({ ...cur!, revoked: [...cur!.revoked, ...Array.from({ length: 4999 }, (_, i) => `n-${i}`)] }));
    expect(await gateCode(pub, o, 'manual', x, X)).toBe('CREDENTIAL_REVOKED');
    const actx = await ask(pub, o, 'manual', a, A);
    for (const serial of ['b-1', 'b-2']) {
      const b = await narrow(a, A, B, serial);
      expect(as(await revokeNarrowedOp(deps(pub), actx, b[1])).ok).toBe(true);
      expect(await gateCode(pub, o, 'manual', b, B)).toBe('CREDENTIAL_REVOKED');
    }
    expect(await gateCode(pub, o, 'manual', x, X), 'the partner the publisher revoked is still refused').toBe('CREDENTIAL_REVOKED');
    // One more of the publisher's own takes nothing away either.
    await revokeCredential(deps(pub), o, 'manual', 'another-one');
    expect(await gateCode(pub, o, 'manual', x, X)).toBe('CREDENTIAL_REVOKED');
    expect(await gateCode(pub, o, 'manual', a, A), 'the holder that revoked its own keeps its credential').toBe('ok');
  });

  it('a revocation leaves the publisher\'s list once its credential has ended, and not before', async () => {
    const X = await generateKeyPair();
    const x = await issue(pub, o, X, { days: 1 });
    await revokeCredential(deps(pub), o, 'manual', docOf(x[0]!).serial);
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now: now + 20 * 3600_000 });
    try {
      await revokeCredential(deps(pub), o, 'manual', 'later-1');
      expect((await readPublication(pub.storage, o, 'manual'))!.revoked).toContain(docOf(x[0]!).serial);
      vi.setSystemTime(now + 25 * 3600_000);
      await revokeCredential(deps(pub), o, 'manual', 'later-2');
      expect((await readPublication(pub.storage, o, 'manual'))!.revoked).toEqual(['later-1', 'later-2']);
    } finally { vi.useRealTimers(); }
  });

  it('holders below a partner cannot use up the revocations the partner has', async () => {
    const A = await generateKeyPair(); const D = await generateKeyPair(); const E = await generateKeyPair();
    const a = await issue(pub, o, A, { may_narrow: true });
    const d = await narrow(a, A, D, 'd-serial', { may_narrow: true });
    const dctx = await ask(pub, o, 'manual', d, D);
    const until = new Date(Date.now() + 86_400_000).toISOString();
    const root = docOf(a[0]!).serial;
    await pub.storage.setMemory({
      key: `pubchain:${o}:${root}`, ownerGaii: PUB_GAII, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: until, updatedAt: until,
      value: { spec: 'aimeat.publication-chain/1', pq: [], revoked: Array.from({ length: 500 }, (_, i) => ({ serial: `f-${i}`, above: [root, 'd-serial'], until, at: until })) },
    } as never);
    const e = await narrow(d, D, E, 'e-serial');
    expect(as(await revokeNarrowedOp(deps(pub), dctx, e[2])).code).toBe('REVOKE_LIMIT');
    expect(await gateCode(pub, o, 'manual', e, E), 'the refused revocation wrote nothing').toBe('ok');
    // The partner still revokes D, which ends everything below D and makes room again.
    expect(as(await revokeNarrowedOp(deps(pub), await ask(pub, o, 'manual', a, A), d[1])).ok).toBe(true);
    expect(await gateCode(pub, o, 'manual', d, D)).toBe('CREDENTIAL_REVOKED');
    expect(await gateCode(pub, o, 'manual', e, E)).toBe('CREDENTIAL_REVOKED');
    const rec = (await pub.storage.getMemory(PUB_GAII, `pubchain:${o}:${root}`))!.value as unknown as { revoked: unknown[] };
    expect(rec.revoked).toHaveLength(1);
  });

  it('a serial has a length, and a narrowed credential does not take another one\'s', async () => {
    const A = await generateKeyPair(); const B = await generateKeyPair(); const C = await generateKeyPair();
    const a = await issue(pub, o, A, { may_narrow: true });
    const c = await issue(pub, o, C);
    expect(await gateCode(pub, o, 'manual', await narrow(a, A, B, 's'.repeat(5000)), B)).toBe('INVALID_CREDENTIAL');
    expect(await gateCode(pub, o, 'manual', await narrow(a, A, B, docOf(c[0]!).serial), B)).toBe('INVALID_CREDENTIAL');
    expect(await gateCode(pub, o, 'manual', await narrow(a, A, B, 'b-ok'), B)).toBe('ok');
    expect(as(await revokeCredential(deps(pub), o, 'manual', 's'.repeat(5000))).code).toBe('VALIDATION_ERROR');
  });
});

const DAY = 86_400_000;
const inDays = (d: number): string => new Date(Date.now() + d * DAY).toISOString();

describe('a credential made again with the same serial and a later end', () => {
  it('a revocation below it stays when the one above is revoked until an earlier end', async () => {
    const [A, B, C, D] = await Promise.all([generateKeyPair(), generateKeyPair(), generateKeyPair(), generateKeyPair()]) as [Key, Key, Key, Key];
    const a = await issue(pub, o, A, { may_narrow: true });
    const short = await narrow(a, A, B, 'b-serial', { may_narrow: true, expires_at: inDays(1) });
    const long = await narrow(a, A, B, 'b-serial', { may_narrow: true, expires_at: inDays(20) });
    const c = await narrow(long, B, C, 'c-serial', { expires_at: inDays(15) });
    await revokeNarrowedOp(deps(pub), await ask(pub, o, 'manual', long, B), c[2]);
    await revokeNarrowedOp(deps(pub), await ask(pub, o, 'manual', a, A), short[1]);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * DAY });
    try {
      await revokeNarrowedOp(deps(pub), await ask(pub, o, 'manual', a, A), (await narrow(a, A, D, 'd-serial'))[1]);
      expect(await gateCode(pub, o, 'manual', c, C)).toBe('CREDENTIAL_REVOKED');
    } finally { vi.useRealTimers(); }
  });

  it('designed use: a revocation still leaves the record once its credential has ended', async () => {
    const [A, B, C] = await Promise.all([generateKeyPair(), generateKeyPair(), generateKeyPair()]) as [Key, Key, Key];
    const a = await issue(pub, o, A, { may_narrow: true });
    await revokeNarrowedOp(deps(pub), await ask(pub, o, 'manual', a, A), (await narrow(a, A, B, 'b-serial', { expires_at: inDays(1) }))[1]);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * DAY });
    try {
      await revokeNarrowedOp(deps(pub), await ask(pub, o, 'manual', a, A), (await narrow(a, A, C, 'c-serial', { expires_at: inDays(5) }))[1]);
      const kept = (await pub.storage.getMemory(PUB_GAII, keys.chain(o, docOf(a[0]!).serial)))!.value as unknown as { revoked: Array<{ serial: string }> };
      expect(kept.revoked.map(r => r.serial)).toEqual(['c-serial']);
    } finally { vi.useRealTimers(); }
  });

  it('the publisher\'s revocation made again holds until the later end', async () => {
    await revokeCredential(deps(pub), o, 'manual', 'made-below');
    const until = async () => (await readPublication(pub.storage, o, 'manual'))!.revoked_until!.map(r => Date.parse(r.until));
    const [first] = await until();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 100 * DAY });
    try { await revokeCredential(deps(pub), o, 'manual', 'made-below'); } finally { vi.useRealTimers(); }
    const second = await until();
    expect(second).toHaveLength(1);
    expect(second[0]! - first!).toBeGreaterThan(99 * DAY);
  });

  it('keeps its notice address until its own end once it has pulled', async () => {
    const A = await generateKeyPair(); const B = await generateKeyPair();
    const a = await issue(pub, o, A, { may_narrow: true });
    await notifyOp(deps(pub), await ask(pub, o, 'manual', await narrow(a, A, B, 'b-serial', { expires_at: inDays(1) }), B), 'https://b.example/n');
    const again = await narrow(a, A, B, 'b-serial', { expires_at: inDays(20) });
    await changesOp(deps(pub), await ask(pub, o, 'manual', again, B), 0);
    expect((await readFollowers(pub.storage, o, 'manual')).notify['b-serial']!.expires_at).toBe(docOf(again[1]!).expires_at);
  });
});

describe('limits for everybody below one partner', () => {
  it('keys a partner makes for itself share one number of open feedback items; the partner and safety observations do not', async () => {
    const A = await generateKeyPair();
    const a = await issue(pub, o, A, { may_narrow: true, label: 'Partner A' });
    const actx = await ask(pub, o, 'manual', a, A);
    let sent = 0; let code = '';
    for (let k = 0; k < 6 && !code; k++) {
      const ctx = await ctxBelow(actx, k);
      for (let i = 0; i < 10; i++) {
        const r = as(await sendFeedbackOp(deps(pub), ctx, { kind: 'wish', text: `wish ${k}-${i}` }));
        if (r.ok) sent++; else { code = String(r.code); break; }
      }
    }
    expect({ sent, code }).toEqual({ sent: 50, code: 'FEEDBACK_LIMIT' });
    expect(as(await sendFeedbackOp(deps(pub), await ctxBelow(actx, 9), { kind: 'safety', text: 'The valve leaks' })).ok).toBe(true);
    expect(as(await sendFeedbackOp(deps(pub), actx, { kind: 'bug', text: 'From the partner itself' })).ok).toBe(true);
    // An answer makes room, as it does for one holder.
    const first = (await readFeedback(pub.storage, o, 'manual')).items.find(i => i.kind === 'wish')!;
    await feedbackUpdate(deps(pub), o, 'manual', first.id, { status: 'declined' });
    expect(as(await sendFeedbackOp(deps(pub), await ctxBelow(actx, 7), { kind: 'wish', text: 'now it fits' })).ok).toBe(true);
  });

  it('two partners do not share the number', async () => {
    const A = await generateKeyPair(); const B = await generateKeyPair();
    const actx = await ask(pub, o, 'manual', await issue(pub, o, A, { may_narrow: true }), A);
    const bctx = await ask(pub, o, 'manual', await issue(pub, o, B, { may_narrow: true }), B);
    for (let k = 0; k < 5; k++) for (let i = 0; i < 10; i++) expect(as(await sendFeedbackOp(deps(pub), await ctxBelow(actx, k), { text: 'x' })).ok).toBe(true);
    expect(as(await sendFeedbackOp(deps(pub), { ...await ctxBelow(bctx, 70), via: ['Partner B'] }, { text: 'y' })).ok).toBe(true);
  });

  it('the acknowledgement list holds 200 holders below a partner; the next one is told it is not listed', async () => {
    const A = await generateKeyPair();
    const actx = await ask(pub, o, 'manual', await issue(pub, o, A, { may_narrow: true, label: 'Partner A' }), A);
    await postChange(deps(pub), o, 'manual', { kind: 'safety', title: 'Close valve 3' });
    for (let k = 0; k < 200; k++) expect(as(await ackOp(deps(pub), await ctxBelow(actx, k), 1)).listed).toBeUndefined();
    const next = as(await ackOp(deps(pub), await ctxBelow(actx, 200), 1));
    expect({ ok: next.ok, listed: next.listed }).toEqual({ ok: true, listed: false });
    // One that is listed reads its own time again, and the partner itself is always listed.
    expect(as(await ackOp(deps(pub), await ctxBelow(actx, 3), 1)).listed).toBeUndefined();
    expect(as(await ackOp(deps(pub), actx, 1)).listed).toBeUndefined();
    expect(Object.keys((await readFollowers(pub.storage, o, 'manual')).acks['1']!)).toHaveLength(201);
  });

  it('the holders below a partner have 200 notice addresses together; the partner always has its own', async () => {
    const A = await generateKeyPair();
    const actx = await ask(pub, o, 'manual', await issue(pub, o, A, { may_narrow: true, label: 'Partner A' }), A);
    for (let k = 0; k < 200; k++) expect(as(await notifyOp(deps(pub), await ctxBelow(actx, k), `https://h${k}.example/n`)).ok).toBe(true);
    expect(as(await notifyOp(deps(pub), await ctxBelow(actx, 200), 'https://h200.example/n')).code).toBe('NOTIFY_LIMIT');
    expect(as(await notifyOp(deps(pub), await ctxBelow(actx, 5), 'https://moved.example/n')).ok, 'one that has an address changes it').toBe(true);
    expect(as(await notifyOp(deps(pub), actx, 'https://a.example/n')).ok).toBe(true);
    const { notify } = await readFollowers(pub.storage, o, 'manual');
    expect(Object.keys(notify)).toHaveLength(201);
    expect(notify['below-200']).toBeUndefined();
    // An address given up makes room.
    expect(as(await notifyOp(deps(pub), await ctxBelow(actx, 5), null)).ok).toBe(true);
    expect(as(await notifyOp(deps(pub), await ctxBelow(actx, 200), 'https://h200.example/n')).ok).toBe(true);
  });

  it('a narrowed credential with another holder\'s serial does not move that holder\'s notices', async () => {
    const A = await generateKeyPair(); const B = await generateKeyPair();
    const actx = await ask(pub, o, 'manual', await issue(pub, o, A, { may_narrow: true }), A);
    const bctx = await ask(pub, o, 'manual', await issue(pub, o, B, { may_narrow: true }), B);
    const theirs = await ctxBelow(actx, 1);
    await notifyOp(deps(pub), theirs, 'https://h1.example/n');
    const taken = { ...await ctxBelow(bctx, 1), holder: 'key:other' };
    expect(as(await notifyOp(deps(pub), taken, 'https://other.example/n')).code).toBe('INVALID_CREDENTIAL');
    expect((await readFollowers(pub.storage, o, 'manual')).notify['below-1']!.url).toBe('https://h1.example/n');
  });

  it('one holder with the same serial in two chains moves only the address of the credential it asks with', async () => {
    const [A, B, C] = await Promise.all([generateKeyPair(), generateKeyPair(), generateKeyPair()]) as [Key, Key, Key];
    const a = await issue(pub, o, A, { may_narrow: true });
    const b = await issue(pub, o, B, { may_narrow: true });
    await notifyOp(deps(pub), await ask(pub, o, 'manual', await narrow(a, A, C, 'same-serial'), C), 'https://c.example/n');
    expect(as(await notifyOp(deps(pub), await ask(pub, o, 'manual', await narrow(b, B, C, 'same-serial'), C), null)).code).toBe('INVALID_CREDENTIAL');
    expect((await readFollowers(pub.storage, o, 'manual')).notify['same-serial']!.url).toBe('https://c.example/n');
  });

  it('a revocation holds in its own chain, below it too, and ends the addresses there', async () => {
    const [A, B, C, D, E] = await Promise.all([generateKeyPair(), generateKeyPair(), generateKeyPair(), generateKeyPair(), generateKeyPair()]) as [Key, Key, Key, Key, Key];
    const a = await issue(pub, o, A, { may_narrow: true });
    const toB = await narrow(a, A, B, 'b-serial', { may_narrow: true });
    const toC = await narrow(toB, B, C, 'c-serial', { may_narrow: true });
    const toD = await narrow(toC, C, D, 'd-serial');
    // Beside them a credential the partner itself made with c's serial.
    const other = await narrow(a, A, E, 'c-serial');
    await notifyOp(deps(pub), await ask(pub, o, 'manual', toD, D), 'https://d.example/n');
    await notifyOp(deps(pub), await ask(pub, o, 'manual', other, E), 'https://e.example/n');
    expect(as(await revokeNarrowedOp(deps(pub), await ask(pub, o, 'manual', toB, B), toC[2])).ok).toBe(true);
    expect([await gateCode(pub, o, 'manual', toC, C), await gateCode(pub, o, 'manual', toD, D)]).toEqual(['CREDENTIAL_REVOKED', 'CREDENTIAL_REVOKED']);
    expect([await gateCode(pub, o, 'manual', other, E), await gateCode(pub, o, 'manual', toB, B)]).toEqual(['ok', 'ok']);
    expect(Object.values((await readFollowers(pub.storage, o, 'manual')).notify).map(n => n.url)).toEqual(['https://e.example/n']);
    // The same serial revoked in the other chain leaves the first revocation in the record.
    expect(as(await revokeNarrowedOp(deps(pub), await ask(pub, o, 'manual', a, A), other[1])).ok).toBe(true);
    expect([await gateCode(pub, o, 'manual', other, E), await gateCode(pub, o, 'manual', toC, C), await gateCode(pub, o, 'manual', toB, B)]).toEqual(['CREDENTIAL_REVOKED', 'CREDENTIAL_REVOKED', 'ok']);
  });
});

describe('the holder\'s ML-DSA-65 key', () => {
  /** A holder's request with or without its ML-DSA-65 signature, run as the server runs it. */
  async function gate(chain: SignedDocument[], key: { publicKey: string; privateKey: string }, signPq: boolean) {
    const r = await holderRequest(o, 'manual', chain, key);
    const raw = Buffer.from(JSON.stringify(r.body));
    const at = new Date().toISOString();
    const headers = { ...r.headers, host: 'pub.example', ...(signPq ? {
      'x-aimeat-pq-signature': mlDsaSign(deriveNodeMlDsaKey(key.privateKey), pqRequestMessage('POST', 'pub.example', r.path, at, raw)), 'x-aimeat-pq-timestamp': at,
    } : {}) };
    const view = { method: 'POST', originalUrl: r.path, headers, rawBody: raw, body: r.body };
    const out = await requestContext.run({ signedRequest: () => view }, () => holderGate(deps(pub), { owner: o, id: 'manual', headers: r.headers, method: 'POST', path: r.path, body: r.body }));
    return out.ok ? 'ok' : out.code;
  }

  it('is asked for from the first request that carries its signature, and never before', async () => {
    const A = await generateKeyPair();
    const a = await issue(pub, o, A, { holder_pq_key: deriveNodeMlDsaKey(A.privateKey).publicKey });
    expect(await gate(a, A, false), 'a holder on an older version sends none').toBe('ok');
    expect(await gate(a, A, false)).toBe('ok');
    expect(await gate(a, A, true)).toBe('ok');
    expect(await gate(a, A, false), 'the Ed25519 key alone is not enough any more').toBe('PQ_SIGNATURE_REQUIRED');
    expect(await gate(a, A, true)).toBe('ok');
  });

  it('a credential with the serial of another holder\'s does not hold that holder to a key', async () => {
    const [A, B, C, D] = await Promise.all([generateKeyPair(), generateKeyPair(), generateKeyPair(), generateKeyPair()]) as [Key, Key, Key, Key];
    const pqOf = (k: Key) => ({ key: k.publicKey, pq_key: deriveNodeMlDsaKey(k.privateKey).publicKey });
    const a = await issue(pub, o, A, { may_narrow: true });
    const viaB = await narrow(a, A, B, 'b-serial', { may_narrow: true });
    const c = await narrow(a, A, C, 'same-serial', { holder: pqOf(C) });
    const d = await narrow(viaB, B, D, 'same-serial', { holder: pqOf(D) });
    expect(await gate(d, D, true)).toBe('ok');
    expect(await gate(d, D, false)).toBe('PQ_SIGNATURE_REQUIRED');
    expect(await gate(c, C, false), 'c has sent no such signature yet').toBe('ok');
  });

  it('is still asked for after the end of the first credential, of one made again with the same serial', async () => {
    const A = await generateKeyPair(); const B = await generateKeyPair(); const C = await generateKeyPair();
    const holder = (k: Key) => ({ key: k.publicKey, pq_key: deriveNodeMlDsaKey(k.privateKey).publicKey });
    const a = await issue(pub, o, A, { may_narrow: true });
    const first = await narrow(a, A, B, 'b-serial', { holder: holder(B), expires_at: inDays(1) });
    const again = await narrow(a, A, B, 'b-serial', { holder: holder(B), expires_at: inDays(20) });
    expect([await gate(first, B, true), await gate(again, B, true)]).toEqual(['ok', 'ok']);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * DAY });
    try {
      // Another holder's first signature writes the record again.
      expect(await gate(await narrow(a, A, C, 'c-serial', { holder: holder(C) }), C, true)).toBe('ok');
      expect(await gate(again, B, false)).toBe('PQ_SIGNATURE_REQUIRED');
    } finally { vi.useRealTimers(); }
  });

  it('a credential that names no such key works as before', async () => {
    const A = await generateKeyPair();
    const a = await issue(pub, o, A);
    expect(await gate(a, A, true)).toBe('ok');
    expect(await gate(a, A, false)).toBe('ok');
  });
});

describe('what a caller without a credential is told', () => {
  it('gives the same answers for a publication that is there and one that is not', async () => {
    const A = await generateKeyPair(); const S = await generateKeyPair();
    const a = await issue(pub, o, A);
    const forged = [{ ...a[0]!, text: a[0]!.text.replace('"may_narrow":false', '"may_narrow":true') }];
    const seen = async (id: string) => {
      const bare = await holderGate(deps(pub), { owner: o, id, headers: {}, method: 'POST', path: '/x', body: {} });
      return [bare.ok ? 'ok' : bare.code, await gateCode(pub, o, id, forged, A), await gateCode(pub, o, id, await narrowedFor(a, S), S)];
    };
    expect(await seen('manual')).toEqual(await seen('prices'));
  });
  /** A chain of another publisher. */
  async function narrowedFor(_a: SignedDocument[], key: { publicKey: string; privateKey: string }): Promise<SignedDocument[]> {
    const other = await newNode();
    await createPublication(deps(other), o, { id: 'manual', title: 'O' });
    return issue(other, o, key);
  }

  it('a former partner asks for another publication and is told the same whether it exists', async () => {
    const A = await generateKeyPair();
    const a = await issue(pub, o, A);
    await createPublication(deps(pub), o, { id: 'prices', title: 'P' });
    await revokeCredential(deps(pub), o, 'manual', docOf(a[0]!).serial);
    expect([await gateCode(pub, o, 'prices', a, A), await gateCode(pub, o, 'secret-plan', a, A)]).toEqual(['NOT_COVERED', 'NOT_COVERED']);
  });

  it('the holder of a credential for a publication that is gone is told so', async () => {
    const A = await generateKeyPair();
    const a = await issue(pub, o, A);
    await pub.storage.deleteMemory(PUB_GAII, keys.publication(o, 'manual'));
    expect(await gateCode(pub, o, 'manual', a, A)).toBe('PUBLICATION_NOT_FOUND');
  });
});

describe('a long change stream', () => {
  async function followed(chain: SignedDocument[], A: Node): Promise<void> {
    const now = new Date().toISOString();
    const pq = deriveNodeMlDsaKey(pub.key.privateKey).publicKey;
    const rec: FollowRecord = {
      spec: 'aimeat.follow/1', owner: 'bob', publisher: PUB, publisher_owner: o, publication: 'manual', url: PUB_URL,
      keys: { publicKey: pub.key.publicKey, pqPublicKey: pq }, chain, tags: {}, expires_at: docOf(chain[0]!).expires_at, since: 0, head: 0, entries: [], followed_at: now,
    };
    await A.storage.setMemory({ key: keys.follow('bob', PUB, 'manual'), ownerGaii: PUB_GAII, value: rec, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
  }

  it('arrives whole in one pull, in documents a follower accepts', async () => {
    const A = await newNode();
    net.publisher = pub;
    for (let i = 1; i <= 45; i++) await postChange(deps(pub), o, 'manual', { title: `Change ${i}`, text: 'ä'.repeat(3000) });
    await followed(await issue(pub, o, A.key), A);
    const pulled = as(await pullOp(deps(A, FOL), 'bob', PUB, 'manual'));
    expect({ ok: pulled.ok, head: pulled.head, entries: pulled.new_entries, more: pulled.more }).toEqual({ ok: true, head: 45, entries: 45, more: undefined });
    const copy = as(await readFollowed(deps(A, FOL), 'bob', PUB, 'manual')).following as { entries: Array<{ seq: number }> };
    expect(copy.entries.map(e => e.seq)).toEqual(Array.from({ length: 45 }, (_, i) => i + 1));
  });

  it('a follower on an older version, which asks once and keeps the head, has the rest after its next pulls', async () => {
    const A = await generateKeyPair();
    for (let i = 1; i <= 45; i++) await postChange(deps(pub), o, 'manual', { title: `Change ${i}`, text: 'x'.repeat(3000) });
    const ctx = await ask(pub, o, 'manual', await issue(pub, o, A), A);
    const got: number[] = [];
    let head = 0;
    for (let pull = 0; pull < 5; pull++) {
      const out = await changesOp(deps(pub), ctx, head) as unknown as { changes: SignedDocument };
      const read = await readSignedDocument<{ kind: string; head: number; truncated: boolean; entries: Array<{ seq: number }> }>(out.changes, CHANGES_KIND, { publicKey: pub.key.publicKey, pqPublicKey: null });
      if (!read.ok) throw new Error(read.code);
      expect(read.document.truncated).toBe(false);
      got.push(...read.document.entries.map(e => e.seq));
      head = read.document.head;
    }
    expect(got).toEqual(Array.from({ length: 45 }, (_, i) => i + 1));
  });

  it('a short stream is one document that says nothing of more', async () => {
    const A = await generateKeyPair();
    await postChange(deps(pub), o, 'manual', { title: 'One' });
    const out = await changesOp(deps(pub), await ask(pub, o, 'manual', await issue(pub, o, A), A), 0) as unknown as { changes: SignedDocument };
    expect(JSON.parse(out.changes.text)).toMatchObject({ head: 1, truncated: false, entries: [{ seq: 1, title: 'One' }] });
    expect(JSON.parse(out.changes.text)).not.toHaveProperty('more');
  });

  it('a request to the publisher carries this node\'s ML-DSA-65 signature, whoever narrowed the credential', async () => {
    const A = await generateKeyPair(); const R = await newNode();
    const pqR = deriveNodeMlDsaKey(R.key.privateKey);
    setRequestSigningKey(pqR, FOL);
    net.publisher = pub;
    await postChange(deps(pub), o, 'manual', { title: 'One' });
    const chain = await narrow(await issue(pub, o, A, { may_narrow: true }), A, R.key, 'r-serial', { holder: { key: R.key.publicKey, pq_key: pqR.publicKey } } as Partial<UseRight>);
    await followed(chain, R);
    expect(as(await pullOp(deps(R, FOL), 'bob', PUB, 'manual')).ok).toBe(true);
    expect(net.sent[0]!.headers).toHaveProperty('x-aimeat-pq-signature');
    // The publisher has seen it: a request with the Ed25519 signature alone is refused from now on.
    expect(await gateCode(pub, o, 'manual', chain, R.key)).toBe('PQ_SIGNATURE_REQUIRED');
    expect(as(await pullOp(deps(R, FOL), 'bob', PUB, 'manual')).ok).toBe(true);
  });

  it('the owner\'s list names every publication once, whatever else is kept beside it', async () => {
    await createPublication(deps(pub), o, { id: 'prices', title: 'P' });
    await postChange(deps(pub), o, 'manual', { title: 'One' });
    const list = as(await listPublications(deps(pub), o)).publications as Array<{ id: string; head: number }>;
    expect(list.map(p => `${p.id}:${p.head}`).sort()).toEqual(['manual:1', 'prices:0']);
  });
});
