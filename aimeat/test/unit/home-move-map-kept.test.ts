/**
 * @file test/unit/home-move-map-kept.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A home move carries the person's membership map (`federation.memberships`): the teams they
 *   are in on third nodes. The old home's own list, sent beside the copy (move-home.ts tellNewHome), changes
 *   only the old home's entry on that map, so the third nodes' entries still arrive. A list a node sends
 *   while the copy runs is the newer word and stays; the new home itself gets no entry.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-move-map-kept.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const hub = vi.hoisted(() => ({
  fn: null as null | ((...a: unknown[]) => Promise<unknown>),
  notice: null as null | ((init: { headers: Record<string, string>; body: string }) => Promise<unknown>),
}));
vi.mock('../../src/services/identity-record/move-wire.js', async (orig) => {
  const real = await orig<typeof import('../../src/services/identity-record/move-wire.js')>();
  return { ...real, sendMove: (...a: unknown[]) => hub.fn!(...a) };
});
vi.mock('../../src/utils/peer-fetch.js', async (orig) => {
  const real = await orig<typeof import('../../src/utils/peer-fetch.js')>();
  return { ...real, peerFetch: async (_url: string, init: { headers: Record<string, string>; body: string }) => hub.notice!(init) };
});

import { moveWorld, type MovePerson, type MoveWorld } from '../helpers/home-move-nodes.js';
import { confirmMoveOut } from '../../src/services/identity/move-home.js';
import { startMoveIn } from '../../src/services/identity/move-new.js';
import { getMoveIn } from '../../src/services/identity-record/move-store.js';
import { hasNodeAuthConsent } from '../../src/services/federation/auth-consent-read.js';
import {
  membershipNoticeRefusal, nodeOfOrganism, recordMemberships, registerMembershipNotices,
} from '../../src/services/federation/member-act/memberships.js';
import { MEMBERSHIPS_KEY, readMemberships } from '../../src/services/member-account/memberships.js';

const V = 'aimeat-third-node';
const V_ORG = 'org-on-the-third-node';
const H_ORG = 'org-at-the-old-home';
let w: MoveWorld;
const people = new Map<string, MovePerson>();
/** Settles when the new home took the old home's notice. */
let taken: Promise<void>;
let took: () => void;

beforeAll(async () => {
  w = await moveWorld('map');
  hub.fn = w.route;
  // The new home's route, POST /v1/federation/membership-notice: the same checks and the same write.
  hub.notice = async (init) => {
    const headers = Object.fromEntries(Object.entries(init.headers).map(([k, v]) => [k.toLowerCase(), v]));
    const out = await membershipNoticeRefusal(w.depsN().config, w.peersN, headers, JSON.parse(init.body));
    if (!out.ok) return { ok: true, status: out.status, body: {} };
    if (!await hasNodeAuthConsent(w.n, out.notice.ghii, out.notice.node)) return { ok: true, status: 403, body: {} };
    await recordMemberships(w.n, out.notice.ghii, out.notice.node, out.notice.organisms);
    took();
    return { ok: true, status: 200, body: {} };
  };
  const at = new Date().toISOString();
  for (const name of ['alice', 'bob', 'carol']) {
    const p = await w.person(name);
    people.set(name, p);
    await w.h.createMembership({ id: `m-${name}`, organismId: H_ORG, ghii: name, role: 'member', status: 'active', joinedAt: at });
    // What the third node told the old home while it was the person's home.
    await recordMemberships(w.h, p.h, V, [{ id: V_ORG, name: 'Third team', role: 'member' }]);
    // The new home had a member account of theirs before the move, so it is on the map as well.
    await recordMemberships(w.h, p.h, w.N, []);
  }
}, 60_000);
afterAll(async () => { await w.close(); });
beforeEach(() => {
  for (const k of Object.keys(w.between)) delete w.between[k];
  taken = new Promise<void>(r => { took = r; });
});

const moved = async (p: MovePerson) => {
  const asked = await startMoveIn(w.depsN(), p.n);
  if (!asked.ok) throw new Error(asked.code);
  expect(await confirmMoveOut(w.depsH(), p.h, { request_id: asked.move.request_id })).toMatchObject({ ok: true, told_new_home: true });
  await w.arrives(p, 'done');
};

describe('the membership map of a person who moves home', () => {
  it('control, no notice from the old home: the third node\'s teams arrive with the copy', async () => {
    const p = people.get('alice')!;
    await moved(p);
    expect(await nodeOfOrganism(w.n, p.n, V_ORG)).toBe(V);
    expect((await getMoveIn(w.n, p.id))?.not_moved ?? []).toEqual([]);
  });

  it('the old home\'s notice taken before the first page: both nodes\' teams are on the map', async () => {
    registerMembershipNotices(w.depsH());
    const p = people.get('bob')!;
    // The first page is on its way while the notice is taken. The wait ends, so a notice sent only
    // after the copy does not stop the move.
    w.between['move-records'] = async (body, handler) => {
      await Promise.race([taken, new Promise(r => setTimeout(r, 500))]);
      return handler(body);
    };
    await moved(p);
    await taken;
    const seen = {
      nodes: Object.keys((await readMemberships(w.n, p.n)).nodes).sort(),
      third: await nodeOfOrganism(w.n, p.n, V_ORG),
      notMoved: ((await getMoveIn(w.n, p.id))?.not_moved ?? []).filter(k => k.key === MEMBERSHIPS_KEY),
    };
    expect(seen).toEqual({ nodes: [w.H, V].sort(), third: V, notMoved: [] });
  });

  it('a third node that sent its newer list during the copy keeps it, and the rest of the old map still arrives', async () => {
    const p = people.get('carol')!;
    const W = 'aimeat-fourth-node';
    await recordMemberships(w.h, p.h, W, [{ id: 'org-fourth', name: 'Fourth team', role: 'member' }]);
    w.between['move-records'] = async (body, handler) => {
      await recordMemberships(w.n, p.n, V, [{ id: 'org-new-on-third', name: 'New team', role: 'admin' }]);
      return handler(body);
    };
    await moved(p);
    await taken;
    const { nodes } = await readMemberships(w.n, p.n);
    expect(nodes[V]!.organisms.map(o => o.id)).toEqual(['org-new-on-third']);
    expect(await nodeOfOrganism(w.n, p.n, 'org-fourth')).toBe(W);
    expect(await nodeOfOrganism(w.n, p.n, H_ORG)).toBe(w.H);
    expect(((await getMoveIn(w.n, p.id))?.not_moved ?? []).filter(k => k.key === MEMBERSHIPS_KEY)).toEqual([]);
  });
});
