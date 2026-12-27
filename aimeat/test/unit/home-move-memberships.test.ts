/**
 * @file test/unit/home-move-memberships.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description After a confirmed home move the old home tells the new home which organisms the person is
 *   in there (services/identity/move-home.ts tellNewHome), so their AI at the new home finds a team that
 *   stayed at the old one. The new home takes that list by its own rules: the signature of the old home
 *   and the person's leave for it, which the move gives. A move the new home did not take sends no list.
 *
 *   The membership is made before the nodes are filed for notices, so the delayed notice of the
 *   membership itself never runs here: what arrives was sent by the move.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/home-move-memberships.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (the nightly sweep's red e2e-federation-home-move).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const hub = vi.hoisted(() => ({
  fn: null as null | ((...a: unknown[]) => Promise<unknown>),
  sent: [] as Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }>,
}));
vi.mock('../../src/services/identity-record/move-wire.js', async (orig) => {
  const real = await orig<typeof import('../../src/services/identity-record/move-wire.js')>();
  return { ...real, sendMove: (...a: unknown[]) => hub.fn!(...a) };
});
vi.mock('../../src/utils/peer-fetch.js', async (orig) => {
  const real = await orig<typeof import('../../src/utils/peer-fetch.js')>();
  return {
    ...real,
    peerFetch: async (url: string, init: { headers: Record<string, string>; body: string }) => {
      hub.sent.push({ url, headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown> });
      return { ok: true, status: 200, body: {} };
    },
  };
});

import { moveWorld, type MovePerson, type MoveWorld } from '../helpers/home-move-nodes.js';
import { confirmMoveOut, moveRound } from '../../src/services/identity/move-home.js';
import { startMoveIn } from '../../src/services/identity/move-new.js';
import { hasNodeAuthConsent } from '../../src/services/federation/auth-consent-read.js';
import { membershipNoticeRefusal, registerMembershipNotices } from '../../src/services/federation/member-act/memberships.js';

const ORG = 'org-barn-team';
let w: MoveWorld;
let alice: MovePerson;
let bob: MovePerson;

beforeAll(async () => {
  w = await moveWorld('teams');
  hub.fn = w.route;
  alice = await w.person('alice');
  bob = await w.person('bob');
  const at = new Date().toISOString();
  await w.h.createOrganism({
    id: ORG, name: 'Barn team', description: '', type: 'project', interests: [],
    creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'], admins: ['alice'], members: ['alice', 'bob'], agentGaiis: [],
    boardId: 'board-barn', joinPolicy: 'invite_only', maxMembers: 100, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${ORG}`, createdAt: at, updatedAt: at,
  });
  await w.h.createMembership({ id: 'm-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: at });
  await w.h.createMembership({ id: 'm-bob', organismId: ORG, ghii: 'bob', role: 'member', status: 'active', joinedAt: at });
  registerMembershipNotices(w.depsH());
}, 60_000);
afterAll(async () => { await w.close(); });
beforeEach(() => {
  hub.sent.length = 0;
  for (const k of Object.keys(w.between)) delete w.between[k];
});

const confirm = async (p: MovePerson) => {
  const asked = await startMoveIn(w.depsN(), p.n);
  if (!asked.ok) throw new Error(asked.code);
  return confirmMoveOut(w.depsH(), p.h, { request_id: asked.move.request_id });
};

describe('the organisms a moved person is in at their old home', () => {
  it('are told to the new home once it took the move, in a notice it takes', async () => {
    expect(await confirm(alice)).toMatchObject({ ok: true, told_new_home: true });
    await vi.waitFor(() => expect(hub.sent).toHaveLength(1));
    const [notice] = hub.sent;
    expect(notice!.url).toBe('https://new.test/v1/federation/membership-notice');
    expect(notice!.body).toEqual({ ghii: alice.n, organisms: [{ id: ORG, name: 'Barn team', role: 'creator' }] });
    // The new home's own two checks of the route: the old home's signature, and the person's leave for it.
    const headers = Object.fromEntries(Object.entries(notice!.headers).map(([k, v]) => [k.toLowerCase(), v]));
    const taken = await membershipNoticeRefusal(w.depsN().config, w.peersN, headers, notice!.body);
    expect(taken).toMatchObject({ ok: true, notice: { ghii: alice.n, node: w.H } });
    expect(await hasNodeAuthConsent(w.n, alice.n, w.H)).toBe(true);
    await w.arrives(alice, 'done');
  });

  it('are not told while the new home has not taken the move, and are told when the round reaches it', async () => {
    w.between['move-confirmed'] = async () => ({ ok: false, status: 502, code: 'NODE_UNREACHABLE', message: 'later' });
    expect(await confirm(bob)).toMatchObject({ ok: true, told_new_home: false });
    await new Promise(r => setTimeout(r, 200));
    expect(hub.sent).toEqual([]);
    delete w.between['move-confirmed'];
    await moveRound(w.depsH());
    await vi.waitFor(() => expect(hub.sent).toHaveLength(1));
    expect(hub.sent[0]!.body).toEqual({ ghii: bob.n, organisms: [{ id: ORG, name: 'Barn team', role: 'member' }] });
    await w.arrives(bob, 'done');
  });
});
