/**
 * @file test/unit/publication-notices.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A publisher's change notices and who takes them (security review portion 47): a revoked or
 *   ended holder gets none, an address gets each once, a following server checks a notice with every key
 *   it holds for that publisher, takes it for five minutes and once, and answers the same whoever it
 *   does not follow; and what other servers are told when an account is erased.
 * @structure who gets a notice · what a following server takes · an erased account
 * @usage node node_modules/vitest/vitest.mjs run test/unit/publication-notices.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { net, newNode, deps, issue, narrow, ask, docOf, FOL, PUB, PUB_URL, type Answer, type Key, type Node } from './publication-harness.js';

vi.mock('../../src/utils/url-validator.js', async orig => ({
  ...await orig<typeof import('../../src/utils/url-validator.js')>(),
  safeFetch: (url: string, init: never) => net.fetch(url, init),
  validateOutboundUrl: async () => ({ valid: true }),
}));

import { generateKeyPair } from '../../src/auth/keypair.js';
import { deriveNodeMlDsaKey } from '../../src/auth/node-pq-key.js';
import { setRequestSigningKey } from '../../src/auth/pq-request.js';
import { createPublication, postChange, revokeCredential } from '../../src/services/federation/publications/publisher.js';
import { changesOp, notifyOp, revokeNarrowedOp } from '../../src/services/federation/publications/holder-ops.js';
import { followOp, noticeRefusal, pullFollows, pullOp, readFollowed, unfollowOp, type FollowRecord } from '../../src/services/federation/publications/follower.js';
import { PUB_GAII, changeFollowers, erasePublicationsOf, keys, publicationRecordsOf, readFollowers } from '../../src/services/federation/publications/store.js';
import { NOTICE_KIND } from '../../src/services/federation/publications/documents.js';
import { signDocument, type SignedDocument } from '../../src/services/federation/network/documents.js';

const o = 'alice';
let pub: Node;
let fol: Node;
beforeEach(async () => {
  net.reset();
  setRequestSigningKey(null, FOL);
  pub = await newNode();
  fol = await newNode();
  net.publisher = pub;
  await createPublication(deps(pub), o, { id: 'manual', title: 'M', narrowing: true });
});
const as = (v: unknown) => v as Answer;
const notices = () => net.sent.filter(s => 'notice' in s.body);
/** Post a change and wait until its notices have been sent. */
async function postAndSettle(title: string): Promise<string[]> {
  const before = notices().length;
  await postChange(deps(pub), o, 'manual', { title });
  // Sent beside the answer, so wait until nothing has come for a while; a busy machine signs slowly.
  for (let quiet = 0; quiet < 12;) {
    const count = notices().length;
    await new Promise(r => setTimeout(r, 40));
    quiet = count === notices().length ? quiet + 1 : 0;
  }
  return notices().slice(before).map(n => n.url).sort();
}
async function notice(over: Record<string, unknown> = {}, by: Key = pub.key): Promise<SignedDocument> {
  const doc = { kind: NOTICE_KIND, publisher: PUB, owner: o, publication: 'manual', at: new Date().toISOString(), change: 1, ...over };
  return (await signDocument({ getNodeKey: async () => by } as never, doc))!;
}
async function follow(who: string, chain: SignedDocument[], over: Partial<FollowRecord> = {}): Promise<void> {
  const now = new Date().toISOString();
  const rec: FollowRecord = {
    spec: 'aimeat.follow/1', owner: who, publisher: PUB, publisher_owner: o, publication: 'manual', url: PUB_URL,
    keys: { publicKey: pub.key.publicKey, pqPublicKey: deriveNodeMlDsaKey(pub.key.privateKey).publicKey },
    chain, tags: {}, expires_at: docOf(chain[0]!).expires_at, since: 0, head: 0, entries: [], followed_at: now, ...over,
  };
  await fol.storage.setMemory({ key: keys.follow(who, PUB, 'manual'), ownerGaii: PUB_GAII, value: rec, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
}
const followed = async (who: string) => as(await readFollowed(deps(fol, FOL), who, PUB, 'manual')).following as { head: number; entries: unknown[]; ended_at?: string } | undefined;

describe('who gets a notice', () => {
  it('a holder the publisher revoked gets none, nor does anybody below it, and its address goes', async () => {
    const X = await generateKeyPair(); const Y = await generateKeyPair(); const L = await generateKeyPair();
    const x = await issue(pub, o, X, { may_narrow: true });
    const y = await narrow(x, X, Y, 'y-serial');
    await notifyOp(deps(pub), await ask(pub, o, 'manual', x, X), 'https://x.example/n');
    await notifyOp(deps(pub), await ask(pub, o, 'manual', y, Y), 'https://y.example/n');
    await notifyOp(deps(pub), await ask(pub, o, 'manual', await issue(pub, o, L), L), 'https://live.example/n');
    expect(await postAndSettle('one')).toEqual(['https://live.example/n', 'https://x.example/n', 'https://y.example/n']);
    await revokeCredential(deps(pub), o, 'manual', docOf(x[0]!).serial);
    expect(await postAndSettle('two')).toEqual(['https://live.example/n']);
    expect(Object.values((await readFollowers(pub.storage, o, 'manual')).notify).map(n => n.url)).toEqual(['https://live.example/n']);
  });

  it('a holder revoked by the one who narrowed its credential gets none', async () => {
    const X = await generateKeyPair(); const Y = await generateKeyPair();
    const x = await issue(pub, o, X, { may_narrow: true });
    const y = await narrow(x, X, Y, 'y-serial');
    const xctx = await ask(pub, o, 'manual', x, X);
    await notifyOp(deps(pub), await ask(pub, o, 'manual', y, Y), 'https://y.example/n');
    await notifyOp(deps(pub), xctx, 'https://x.example/n');
    expect(as(await revokeNarrowedOp(deps(pub), xctx, y[1])).ok).toBe(true);
    expect(await postAndSettle('one')).toEqual(['https://x.example/n']);
  });

  it('a holder whose credential has ended gets none', async () => {
    const X = await generateKeyPair(); const L = await generateKeyPair();
    await notifyOp(deps(pub), await ask(pub, o, 'manual', await issue(pub, o, X, { days: 1 }), X), 'https://x.example/n');
    await notifyOp(deps(pub), await ask(pub, o, 'manual', await issue(pub, o, L, { days: 30 }), L), 'https://live.example/n');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 86_400_000 });
    try {
      expect(await postAndSettle('one')).toEqual(['https://live.example/n']);
    } finally { vi.useRealTimers(); }
  });

  it('an address kept by an earlier version still gets notices, and its next pull tells what is above it', async () => {
    const X = await generateKeyPair(); const Y = await generateKeyPair();
    const x = await issue(pub, o, X, { may_narrow: true });
    const y = await narrow(x, X, Y, 'y-serial');
    const yctx = await ask(pub, o, 'manual', y, Y);
    await changeFollowers(pub.storage, o, 'manual', f => { f.notify['y-serial'] = { url: 'https://y.example/n', holder: yctx.holder, tags: {}, at: new Date().toISOString() }; });
    expect(await postAndSettle('one')).toEqual(['https://y.example/n']);
    await changesOp(deps(pub), yctx, 0);
    expect((await readFollowers(pub.storage, o, 'manual')).notify['y-serial']!.serials).toEqual([docOf(x[0]!).serial, 'y-serial']);
    await revokeCredential(deps(pub), o, 'manual', docOf(x[0]!).serial);
    expect(await postAndSettle('two')).toEqual([]);
  });

  it('an address that several credentials name gets a notice once', async () => {
    const A = await generateKeyPair(); const B = await generateKeyPair();
    for (const k of [A, B]) await notifyOp(deps(pub), await ask(pub, o, 'manual', await issue(pub, o, k), k), 'https://shared.example/n');
    expect(await postAndSettle('one')).toEqual(['https://shared.example/n']);
  });

  it('an address that does not answer stops nobody else\'s notice', async () => {
    net.receiver = async url => { if (url.includes('h1.')) throw new Error('refused'); return 200; };
    for (let i = 0; i < 12; i++) { const k = await generateKeyPair(); await notifyOp(deps(pub), await ask(pub, o, 'manual', await issue(pub, o, k), k), `https://h${i}.example/n`); }
    expect(await postAndSettle('one')).toHaveLength(12);
  });
});

describe('what a following server takes', () => {
  it('a notice reaches the followers whose publisher signed it, whoever else follows a server of the same name', async () => {
    const evil = await newNode();
    const chain = await issue(pub, o, fol.key);
    // carol's own server says it is the publisher's node; her row comes first by its key.
    await follow('aaron-carol', chain, { keys: { publicKey: evil.key.publicKey, pqPublicKey: deriveNodeMlDsaKey(evil.key.privateKey).publicKey }, url: 'https://evil.example' });
    await follow('bob', chain);
    await postChange(deps(pub), o, 'manual', { title: 'one' });
    const checked = await noticeRefusal(deps(fol, FOL), await notice());
    if (!checked.ok) throw new Error(checked.code);
    expect(as(await pullFollows(deps(fol, FOL), checked.notice)).pulled).toBe(1);
    expect((await followed('bob'))!.head).toBe(1);
    expect(net.sent.some(s => s.url.startsWith('https://evil.example')), 'the other server is not asked').toBe(false);
    // Hers reaches her own follow and never bob's.
    const hers = await noticeRefusal(deps(fol, FOL), await notice({}, evil.key));
    if (!hers.ok) throw new Error(hers.code);
    expect(hers.notice.follows.map(f => f.owner)).toEqual(['aaron-carol']);
  });

  it('a notice passes once and inside five minutes', async () => {
    await follow('bob', await issue(pub, o, fol.key));
    const n = await notice();
    expect((await noticeRefusal(deps(fol, FOL), n)).ok).toBe(true);
    expect(as(await noticeRefusal(deps(fol, FOL), n)).code).toBe('REPLAYED');
    expect(as(await noticeRefusal(deps(fol, FOL), await notice({ at: new Date(Date.now() - 6 * 60_000).toISOString() }))).code).toBe('STALE_TIMESTAMP');
    expect((await noticeRefusal(deps(fol, FOL), await notice({ change: 2 }))).ok, 'the publisher\'s next one').toBe(true);
  });

  it('who follows what is not told to a caller whose notice nobody\'s publisher signed', async () => {
    await follow('bob', await issue(pub, o, fol.key));
    const stranger = await generateKeyPair();
    const of = async (over: Record<string, unknown>) => { const r = as(await noticeRefusal(deps(fol, FOL), await notice(over, stranger))); return { status: r.status, code: r.code, message: r.message }; };
    expect(await of({})).toEqual(await of({ publication: 'no-such' }));
    expect(await of({})).toEqual(await of({ publisher: 'no-such-node' }));
  });

  it('finds a follow among thousands', async () => {
    const now = new Date().toISOString();
    for (let i = 0; i < 1200; i++) await fol.storage.setMemory({ key: `follow:a${i}:other-node:x`, ownerGaii: PUB_GAII, value: { spec: 'aimeat.follow/1' }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
    await follow('zoe', await issue(pub, o, fol.key));
    const r = await noticeRefusal(deps(fol, FOL), await notice());
    expect(r.ok && r.notice.follows.map(f => f.owner)).toEqual(['zoe']);
  });
});

describe('two people of one server who follow with the same credential', () => {
  it('one unfollows and the other\'s notices go on; the last one stops them', async () => {
    const chain = await issue(pub, o, fol.key);
    await follow('bob', chain); await follow('carol', chain);
    await notifyOp(deps(pub), await ask(pub, o, 'manual', chain, fol.key), 'https://fol.example/n');
    expect(as(await unfollowOp(deps(fol, FOL), 'bob', PUB, 'manual')).ok).toBe(true);
    expect(await followed('bob')).toBeUndefined();
    expect(await postAndSettle('one')).toEqual(['https://fol.example/n']);
    expect(as(await unfollowOp(deps(fol, FOL), 'carol', PUB, 'manual')).ok).toBe(true);
    expect((await readFollowers(pub.storage, o, 'manual')).notify).toEqual({});
    expect(await postAndSettle('two')).toEqual([]);
  });

  it('a colleague with a credential of their own does not keep the notices of this one', async () => {
    const chain = await issue(pub, o, fol.key); const own = await issue(pub, o, fol.key);
    await follow('bob', chain); await follow('carol', own);
    await notifyOp(deps(pub), await ask(pub, o, 'manual', chain, fol.key), 'https://bob.example/n');
    await notifyOp(deps(pub), await ask(pub, o, 'manual', own, fol.key), 'https://carol.example/n');
    await unfollowOp(deps(fol, FOL), 'bob', PUB, 'manual');
    expect(await postAndSettle('one')).toEqual(['https://carol.example/n']);
  });

  it('a colleague who follows while the notices are being stopped keeps them', async () => {
    const chain = await issue(pub, o, fol.key);
    await follow('bob', chain);
    const real = net.fetch;
    const spy = vi.spyOn(net, 'fetch').mockImplementation(async (url, init) => {
      const res = await real.call(net, url, init);
      if (url.endsWith('/notify') && init.body?.includes('"url":null')) await follow('carol', chain);
      return res;
    });
    try { await unfollowOp(deps(fol, FOL), 'bob', PUB, 'manual'); } finally { spy.mockRestore(); }
    expect(Object.values((await readFollowers(pub.storage, o, 'manual')).notify).map(n => n.url)).toEqual([`https://${FOL}.example/v1/federation/publication-notice`]);
  });
});

describe('a request that crosses the erasure of its own account', () => {
  const at = '2026-12-01T00:00:00.000Z';
  const account = (createdAt: string) => pub.storage.createOwner({ name: 'dora', displayName: 'dora', publicKey: 'pk', roles: ['owner'], createdAt } as never);
  /** Run `then` right after the publication has been written. */
  const afterWrite = (then: () => Promise<void>) => {
    const real = pub.storage.createMemoryIfAbsent.bind(pub.storage);
    return vi.spyOn(pub.storage, 'createMemoryIfAbsent').mockImplementation(async rec => { const done = await real(rec); if (rec.key === 'pub:dora:book') await then(); return done; });
  };

  it('leaves no publication, and takes none of the name\'s next holder', async () => {
    await account(at);
    const spy = afterWrite(async () => {
      await pub.storage.deleteOwner('dora');
      await account(new Date().toISOString());
      await createPublication(deps(pub), 'dora', { id: 'hers', title: 'H' });
    });
    try { expect(as(await createPublication(deps(pub), 'dora', { id: 'book', title: 'B' })).code).toBe('NOT_FOUND'); } finally { spy.mockRestore(); }
    expect((await publicationRecordsOf(pub.storage, 'dora')).map(r => r.key)).toEqual(['pub:dora:hers']);
  });

  it('erased before the request began: nothing is made, and no publisher is asked', async () => {
    expect(as(await createPublication(deps(pub), 'dora', { id: 'book', title: 'B' }, { signedIn: true })).code).toBe('NOT_FOUND');
    expect(as(await followOp(deps(fol, FOL), 'dora', { publisher_url: PUB_URL, publication: 'manual', credential: await issue(pub, o, fol.key) })).code).toBe('NOT_FOUND');
    expect([await publicationRecordsOf(pub.storage, 'dora'), await publicationRecordsOf(fol.storage, 'dora'), net.sent]).toEqual([[], [], []]);
  });

  it('designed use: an account that stays has its publication', async () => {
    await account(at);
    expect(as(await createPublication(deps(pub), 'dora', { id: 'book', title: 'B' })).ok).toBe(true);
    expect((await publicationRecordsOf(pub.storage, 'dora')).map(r => r.key)).toEqual(['pub:dora:book']);
  });

  it('the run after the commit removes what was written up to its time, and leaves what came later', async () => {
    await account(at);
    await createPublication(deps(pub), 'dora', { id: 'early', title: 'E' });
    await new Promise(r => setTimeout(r, 15));
    const line = new Date().toISOString();
    await new Promise(r => setTimeout(r, 15));
    await createPublication(deps(pub), 'dora', { id: 'late', title: 'L' });
    expect(await erasePublicationsOf(pub.storage, 'dora', line)).toBe(1);
    expect((await publicationRecordsOf(pub.storage, 'dora')).map(r => r.key)).toEqual(['pub:dora:late']);
  });
});

describe('an erased account', () => {
  const erased = async () => await import('../../src/services/federation/publications/erased.js');
  const outbox = async (n: Node) => (await n.storage.listMemory(PUB_GAII, { prefix: 'erased.' })).map(r => r.value as unknown as { what: string; attempts: number; urls?: string[] });

  it('a publisher\'s: the following server marks the follow ended, keeps its copy and asks no more', async () => {
    const { keepErasureNotices, retryErasureNotices } = await erased();
    const chain = await issue(pub, o, fol.key);
    await follow('bob', chain);
    await postChange(deps(pub), o, 'manual', { title: 'one' });
    await pullOp(deps(fol, FOL), 'bob', PUB, 'manual');
    await notifyOp(deps(pub), await ask(pub, o, 'manual', chain, fol.key), 'https://fol.example/n');
    net.receiver = async (_url, body) => { const r = await noticeRefusal(deps(fol, FOL), body.notice); if (!r.ok) return r.status; await pullFollows(deps(fol, FOL), r.notice); return 200; };
    expect(await keepErasureNotices(pub.storage, o)).toBe(1);
    await erasePublicationsOf(pub.storage, o);
    expect(await publicationRecordsOf(pub.storage, o)).toEqual([]);
    expect(await retryErasureNotices(deps(pub))).toMatchObject({ sent: 1, kept: 0 });
    expect(await outbox(pub)).toEqual([]);
    const copy = await followed('bob');
    expect({ ended: typeof copy!.ended_at, entries: copy!.entries.length }).toEqual({ ended: 'string', entries: 1 });
    const asked = net.sent.length;
    expect(as(await pullOp(deps(fol, FOL), 'bob', PUB, 'manual')).code).toBe('PUBLICATION_ENDED');
    expect(as(await unfollowOp(deps(fol, FOL), 'bob', PUB, 'manual')).ok).toBe(true);
    expect(net.sent.length, 'the publisher is not asked any more').toBe(asked);
  });

  it('a later account of the same name keeps its followers', async () => {
    const chain = await issue(pub, o, fol.key);
    await follow('bob', chain);
    const before = new Date(Date.parse(docOf(chain[0]!).issued_at) - 1000).toISOString();
    const r = await noticeRefusal(deps(fol, FOL), await notice({ gone: true, erased_at: before }));
    if (!r.ok) throw new Error(r.code);
    expect(as(await pullFollows(deps(fol, FOL), r.notice)).ended).toBe(0);
    expect((await followed('bob'))!.ended_at).toBeUndefined();
  });

  it('a server that does not answer is asked again later, and the ones that answered are not', async () => {
    const { keepErasureNotices, retryErasureNotices } = await erased();
    for (const h of ['up', 'down']) { const k = await generateKeyPair(); await notifyOp(deps(pub), await ask(pub, o, 'manual', await issue(pub, o, k), k), `https://${h}.example/n`); }
    net.receiver = async url => (url.includes('down') ? 503 : 200);
    await keepErasureNotices(pub.storage, o);
    await erasePublicationsOf(pub.storage, o);
    expect(await retryErasureNotices(deps(pub))).toMatchObject({ sent: 0, kept: 1 });
    expect(await outbox(pub)).toMatchObject([{ what: 'gone', attempts: 1, urls: ['https://down.example/n'] }]);
    net.sent = [];
    await retryErasureNotices(deps(pub));
    expect(net.sent, 'not before its time').toEqual([]);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * 60_000 });
    try {
      net.receiver = async () => 200;
      expect(await retryErasureNotices(deps(pub))).toMatchObject({ sent: 1 });
      expect(net.sent.map(s => s.url)).toEqual(['https://down.example/n']);
      net.receiver = async () => 503;
      await keepErasureNotices(pub.storage, o);
      expect(await outbox(pub)).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it('a follower\'s: the publisher stops its notices to that server', async () => {
    const { keepErasureNotices, retryErasureNotices } = await erased();
    const chain = await issue(pub, o, fol.key);
    await follow('bob', chain);
    await notifyOp(deps(pub), await ask(pub, o, 'manual', chain, fol.key), 'https://fol.example/n');
    expect(await keepErasureNotices(fol.storage, 'bob')).toBe(1);
    await erasePublicationsOf(fol.storage, 'bob');
    expect(await retryErasureNotices(deps(fol, FOL))).toMatchObject({ sent: 1 });
    expect((await readFollowers(pub.storage, o, 'manual')).notify).toEqual({});
    expect(await postAndSettle('one')).toEqual([]);
  });

  it('a follower\'s: a colleague who follows with the same credential keeps the notices', async () => {
    const { keepErasureNotices, retryErasureNotices } = await erased();
    const chain = await issue(pub, o, fol.key);
    await follow('bob', chain);
    await follow('carol', chain);
    await notifyOp(deps(pub), await ask(pub, o, 'manual', chain, fol.key), 'https://fol.example/n');
    await keepErasureNotices(fol.storage, 'bob');
    await erasePublicationsOf(fol.storage, 'bob');
    await retryErasureNotices(deps(fol, FOL));
    expect(await postAndSettle('one')).toEqual(['https://fol.example/n']);
  });
});
