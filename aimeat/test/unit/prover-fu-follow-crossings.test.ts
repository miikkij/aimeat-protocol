/**
 * @file test/unit/prover-fu-follow-crossings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof run on portion 47, unit FU: a pull that is under way while the person follows the same
 *   publication again with a new credential, and an unfollow while a colleague follows with the same credential.
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-fu-follow-crossings.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { net, newNode, deps, issue, ask, FOL, PUB, PUB_URL, type Answer, type Node } from './publication-harness.js';

const state = vi.hoisted(() => ({ card: null as unknown }));
vi.mock('../../src/utils/url-validator.js', async orig => ({
  ...await orig<typeof import('../../src/utils/url-validator.js')>(),
  safeFetch: (url: string, init: never) => net.fetch(url, init),
  validateOutboundUrl: async () => ({ valid: true }),
}));
vi.mock('../../src/services/node/card.js', async orig => ({
  ...await orig<typeof import('../../src/services/node/card.js')>(),
  readNodeCard: async () => state.card,
}));

import { deriveNodeMlDsaKey } from '../../src/auth/node-pq-key.js';
import { setRequestSigningKey } from '../../src/auth/pq-request.js';
import { createPublication, postChange } from '../../src/services/federation/publications/publisher.js';
import { followOp, pullOp, readFollowed } from '../../src/services/federation/publications/follower.js';

const o = 'alice';
let pub: Node; let fol: Node;
beforeEach(async () => {
  net.reset();
  setRequestSigningKey(null, FOL);
  pub = await newNode(); fol = await newNode();
  net.publisher = pub;
  state.card = { ok: true, nodeId: PUB, publicKey: pub.key.publicKey, pqPublicKey: deriveNodeMlDsaKey(pub.key.privateKey).publicKey };
  await createPublication(deps(pub), o, { id: 'manual', title: 'M', narrowing: true });
  // The person who follows has an account, as everybody who signs in does.
  await fol.storage.createOwner({ name: 'bob', displayName: 'bob', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
});
const copy = async () => (await readFollowed(deps(fol, FOL), 'bob', PUB, 'manual') as unknown as { following: { head: number; truncated?: boolean; entries: Array<{ title: string }> } }).following;

describe('following again while a pull is under way', () => {
  it('the new credential\'s copy holds every change of the stream', async () => {
    const f = deps(fol, FOL);
    const first = await issue(pub, o, fol.key);
    for (const t of ['one', 'two', 'three']) await postChange(deps(pub), o, 'manual', { title: t });
    expect((await followOp(f, 'bob', { publisher_url: PUB_URL, publication: 'manual', credential: first })).ok).toBe(true);
    expect((await copy()).entries).toHaveLength(3);
    await postChange(deps(pub), o, 'manual', { title: 'four' });
    // The pull of the notice about "four" has its answer on the way when bob follows with the renewed credential.
    const real = net.fetch;
    let release = (): void => undefined;
    const held = new Promise<void>(r => { release = r; });
    let asked = (): void => undefined;
    const sent = new Promise<void>(r => { asked = r; });
    let hold = true;
    const spy = vi.spyOn(net, 'fetch').mockImplementation(async (url, init) => {
      const mine = hold && url.endsWith('/query');
      if (mine) hold = false;
      const res = await real.call(net, url, init);
      if (mine) { asked(); await held; }
      // The old pull is written between bob's new row and the first pull of the new follow.
      if (!mine && url.endsWith('/notify')) { release(); await pulling; }
      return res;
    });
    const pulling: Promise<unknown> = pullOp(f, 'bob', PUB, 'manual');
    await sent;
    const renewed = await issue(pub, o, fol.key, { days: 365 });
    expect((await followOp(f, 'bob', { publisher_url: PUB_URL, publication: 'manual', credential: renewed })).ok).toBe(true);
    spy.mockRestore();
    await pullOp(f, 'bob', PUB, 'manual');
    const c = await copy();
    expect({ head: c.head, titles: c.entries.map(e => e.title), truncated: c.truncated }).toEqual({ head: 4, titles: ['one', 'two', 'three', 'four'], truncated: undefined });
  });
});

describe('a holder\'s message that crosses the publisher\'s erasure', () => {
  it('leaves nothing of the erased account for the next one of that name', async () => {
    const { erasePublicationsOf, publicationRecordsOf } = await import('../../src/services/federation/publications/store.js');
    const { sendFeedbackOp, notifyOp } = await import('../../src/services/federation/publications/holder-ops.js');
    const ctx = await ask(pub, o, 'manual', await issue(pub, o, fol.key), fol.key);
    await erasePublicationsOf(pub.storage, o);
    const sent = await sendFeedbackOp(deps(pub), ctx, { text: 'page 3 is wrong' }) as unknown as Answer;
    const told = await notifyOp(deps(pub), ctx, 'https://fol.example/n') as unknown as Answer;
    expect({ left: (await publicationRecordsOf(pub.storage, o)).map(r => r.key), sent: sent.ok, told: told.ok }).toMatchObject({ left: [] });
  });
});
