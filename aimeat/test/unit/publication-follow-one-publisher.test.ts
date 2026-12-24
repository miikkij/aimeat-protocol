/**
 * @file test/unit/publication-follow-one-publisher.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two publishers of one server use the same publication id, and one person follows both: the
 *   second follow is refused with what to do, and the first one stays and goes on getting its changes. A
 *   renewed credential of the same publisher, and the second publisher after an unfollow, are taken.
 * @usage node node_modules/vitest/vitest.mjs run test/unit/publication-follow-one-publisher.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { net, newNode, deps, issue, FOL, PUB, PUB_URL, type Node } from './publication-harness.js';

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
import { followOp, pullOp, readFollowed, unfollowOp } from '../../src/services/federation/publications/follower.js';

let pub: Node; let fol: Node;
beforeEach(async () => {
  net.reset();
  setRequestSigningKey(null, FOL);
  pub = await newNode(); fol = await newNode();
  net.publisher = pub;
  state.card = { ok: true, nodeId: PUB, publicKey: pub.key.publicKey, pqPublicKey: deriveNodeMlDsaKey(pub.key.privateKey).publicKey };
  // Alice and Carol are two accounts of the publishing server, and both call a publication "manual".
  await createPublication(deps(pub), 'alice', { id: 'manual', title: 'Pumps', narrowing: true });
  await createPublication(deps(pub), 'carol', { id: 'manual', title: 'Boats', narrowing: true });
  await fol.storage.createOwner({ name: 'bob', displayName: 'bob', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
});

const follow = async (owner: string, over: Record<string, unknown> = {}) =>
  followOp(deps(fol, FOL), 'bob', { publisher_url: PUB_URL, publication: 'manual', credential: await issue(pub, owner, fol.key, over) });
const copy = async () => (await readFollowed(deps(fol, FOL), 'bob', PUB, 'manual') as unknown as {
  following: { publisher_owner: string; expires_at: string; entries: Array<{ title: string }> };
}).following;

describe('two publishers of one server with the same publication id', () => {
  it('the second follow is refused, and the first one goes on getting its changes', async () => {
    expect((await follow('alice')).ok).toBe(true);
    net.sent = [];
    const second = await follow('carol') as { ok: boolean; status?: number; code?: string; message?: string };
    expect(second).toMatchObject({ ok: false, status: 409, code: 'ALREADY_FOLLOWING' });
    // The text names whose publication is followed, whose was asked for, and what to do.
    expect(second.message).toMatch(/of alice on pubnode-unit/);
    expect(second.message).toMatch(/unfollow "manual"/);
    expect(second.message).toMatch(/ask carol/);
    // Nothing was asked of the second publisher.
    expect(net.sent).toEqual([]);

    await postChange(deps(pub), 'alice', 'manual', { title: 'pump 3 changed' });
    expect((await pullOp(deps(fol, FOL), 'bob', PUB, 'manual')).ok).toBe(true);
    const c = await copy();
    expect({ of: c.publisher_owner, titles: c.entries.map(e => e.title) }).toEqual({ of: 'alice', titles: ['pump 3 changed'] });
  });

  it('a renewed credential of the same publisher is taken', async () => {
    expect((await follow('alice', { days: 30 })).ok).toBe(true);
    const before = (await copy()).expires_at;
    expect((await follow('alice', { days: 365 })).ok).toBe(true);
    expect(Date.parse((await copy()).expires_at)).toBeGreaterThan(Date.parse(before));
  });

  it('after an unfollow the other publisher is followed', async () => {
    expect((await follow('alice')).ok).toBe(true);
    expect((await unfollowOp(deps(fol, FOL), 'bob', PUB, 'manual')).ok).toBe(true);
    expect((await follow('carol')).ok).toBe(true);
    expect((await copy()).publisher_owner).toBe('carol');
  });
});
