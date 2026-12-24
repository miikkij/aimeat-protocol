/**
 * @file test/unit/prover-fu2-erasure-crossings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof run 2 on portion 47, unit FU: what a person's own request, a partner's request and the outbox
 *   job do beside a whole account erasure (services/owner/erasure.ts). Expected: nothing stays under the released
 *   name, and the publisher is asked to stop the notices of an erased follower.
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-fu2-erasure-crossings.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { net, newNode, deps, issue, ask, FOL, PUB, PUB_URL, type Node } from './publication-harness.js';

const state = vi.hoisted(() => ({ card: null as unknown, whileRead: null as (() => Promise<unknown>) | null }));
vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/utils/url-validator.js', async orig => ({
  ...await orig<typeof import('../../src/utils/url-validator.js')>(),
  safeFetch: (url: string, init: never) => net.fetch(url, init),
  validateOutboundUrl: async () => ({ valid: true }),
}));
vi.mock('../../src/services/node/card.js', async orig => ({
  ...await orig<typeof import('../../src/services/node/card.js')>(),
  readNodeCard: async () => { await state.whileRead?.(); return state.card; },
}));

import { deriveNodeMlDsaKey } from '../../src/auth/node-pq-key.js';
import { setRequestSigningKey } from '../../src/auth/pq-request.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { createPublication, postChange } from '../../src/services/federation/publications/publisher.js';
import { followOp } from '../../src/services/federation/publications/follower.js';
import { notifyOp, sendFeedbackOp } from '../../src/services/federation/publications/holder-ops.js';
import { retryErasureNotices } from '../../src/services/federation/publications/erased.js';
import { PUB_GAII, publicationRecordsOf, readFollowers } from '../../src/services/federation/publications/store.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { twoProviders, people, NODE } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('prover-fu2-erasure-crossings');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const erase = (s: Storage, name: string) => eraseOwner(s, NODE, name, { nodeId: NODE } as AimeatConfig);

let pub: Node;
beforeEach(async () => {
  net.reset();
  state.whileRead = null;
  setRequestSigningKey(null, FOL);
  pub = await newNode();
  net.publisher = pub;
  state.card = { ok: true, nodeId: PUB, publicKey: pub.key.publicKey, pqPublicKey: deriveNodeMlDsaKey(pub.key.privateKey).publicKey };
  await createPublication(deps(pub), 'olga', { id: 'manual', title: 'M' });
  await postChange(deps(pub), 'olga', 'manual', { title: 'for partners only' });
});

/** Runs `job` outside the erasure's own async context, at the moment `match` meets a storage call after which the publications step is done or under way. */
function beside(s: Storage, method: string, match: (a: unknown[]) => boolean, job: () => Promise<unknown>, wait: boolean) {
  let go!: () => void;
  const moment = new Promise<void>(r => { go = r; });
  const ran = moment.then(job);
  const target = s as unknown as Record<string, unknown>;
  const real = (target[method] as (...a: unknown[]) => unknown).bind(s);
  let first = true;
  target[method] = async (...a: unknown[]) => {
    if (first && match(a)) { first = false; go(); if (wait) await ran; else await new Promise(r => setTimeout(r, 200)); }
    return real(...a);
  };
  return { ran, met: () => !first, restore: () => { delete target[method]; } };
}

describe.each(names)('beside an account erasure on %s', name => {
  it('a follow whose account is erased while the publisher\'s card is read leaves nothing under the name', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const key = (await s.getNodeKey()) ?? await (async () => { const n = await newNode(); await s.setNodeKey(n.key.publicKey, n.key.privateKey); return n.key; })();
    const credential = await issue(pub, 'olga', key as never);
    state.whileRead = () => erase(s, p.alice);
    const out = await followOp(deps({ storage: s, key: key as never }, FOL), p.alice, { publisher_url: PUB_URL, publication: 'manual', credential });
    expect({ ok: out.ok, left: (await publicationRecordsOf(s, p.alice)).map(r => r.key) }).toEqual({ ok: false, left: [] });
    expect(Object.keys((await readFollowers(pub.storage, 'olga', 'manual')).notify), 'and no notice address').toEqual([]);
  }, 60_000);

  it('the outbox job that runs during the erasure of a follower does not drop the message to the publisher', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const key = (await s.getNodeKey()) ?? await (async () => { const n = await newNode(); await s.setNodeKey(n.key.publicKey, n.key.privateKey); return n.key; })();
    const d = deps({ storage: s, key: key as never }, FOL);
    expect((await followOp(d, p.alice, { publisher_url: PUB_URL, publication: 'manual', credential: await issue(pub, 'olga', key as never) })).ok).toBe(true);
    expect(Object.keys((await readFollowers(pub.storage, 'olga', 'manual')).notify)).toHaveLength(1);
    const b = beside(s, 'deleteMemory', a => a[0] === PUB_GAII && String(a[1]).startsWith(`follow:${p.alice}:`), () => retryErasureNotices(d), name !== 'sqlite');
    await erase(s, p.alice);
    b.restore();
    expect(b.met()).toBe(true);
    await b.ran;
    await retryErasureNotices(d);
    expect(Object.keys((await readFollowers(pub.storage, 'olga', 'manual')).notify), 'the publisher was asked to stop').toEqual([]);
  }, 60_000);

  it('a partner\'s feedback and address, and a new publication, written while the erasure is open go with it', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const key = (await s.getNodeKey()) as never as { publicKey: string; privateKey: string };
    const me = { storage: s, key };
    expect((await createPublication(deps(me), p.alice, { id: 'manual', title: 'M' })).ok).toBe(true);
    const K = await newNode();
    const ctx = await ask(me, p.alice, 'manual', await issue(me, p.alice, K.key), K.key);
    const b = beside(s, 'deletePasskeysByOwner', a => a[0] === p.alice, async () => [
      await sendFeedbackOp(deps(me), ctx, { text: 'page 3 is wrong' }), await notifyOp(deps(me), ctx, 'https://k.example/n'),
      await createPublication(deps(me), p.alice, { id: 'other', title: 'O' }),
    ], name !== 'sqlite');
    await erase(s, p.alice);
    b.restore();
    expect(b.met()).toBe(true);
    await b.ran;
    expect((await publicationRecordsOf(s, p.alice)).map(r => r.key)).toEqual([]);
  }, 60_000);
});
