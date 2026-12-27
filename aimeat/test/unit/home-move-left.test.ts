/**
 * @file test/unit/home-move-left.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a home move leaves at the old home, and what it does not write over at the new one:
 *   the permission of a home computer to act in the account ends and can be given again; connected
 *   accounts and scheduled posts stay, still work, and are counted for the person at both homes; a file
 *   the new home holds under the same key stays. Two nodes in one process. Beside each: closing and
 *   opening an account keeps the permission, and a file that is not there yet arrives.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/home-move-left.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const hub = vi.hoisted(() => ({ fn: null as null | ((...a: unknown[]) => Promise<unknown>) }));
vi.mock('../../src/services/identity-record/move-wire.js', async (orig) => {
  const real = await orig<typeof import('../../src/services/identity-record/move-wire.js')>();
  return { ...real, sendMove: (...a: unknown[]) => hub.fn!(...a) };
});

import { moveWorld, type MovePerson, type MoveWorld } from '../helpers/home-move-nodes.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { recordPeerOrigin } from '../../src/services/peer/origin.js';
import { approveHomeAccount, homeAccountFor } from '../../src/services/home-link/account-access.js';
import { accountRequestText, encodeAccountRequest } from '../../src/services/home-link-record/account-contract.js';
import { homeComputers } from '../../src/services/home-link-record/store.js';
import { homeUrlOf } from '../../src/utils/home-route.js';
import { confirmMoveOut } from '../../src/services/identity/move-home.js';
import { confirmArrived, moveStatus, startMoveIn } from '../../src/services/identity/move-new.js';
import { moveWithKey } from '../../src/services/identity/move-key.js';
import { receivePersonMoved } from '../../src/services/federation-accounts/moved-notice.js';
import { createMoveKey, storedHomeLog } from '../../src/services/identity-record/person-store.js';
import { getMoveIn, getMoveOut } from '../../src/services/identity-record/move-store.js';
import { deactivateOwner, reactivateOwner } from '../../src/services/owner/lifecycle.js';

let w: MoveWorld;
beforeAll(async () => { w = await moveWorld('left'); hub.fn = w.route; }, 60_000);
afterAll(async () => { await w.close(); });
beforeEach(() => { for (const k of Object.keys(w.between)) delete w.between[k]; });

const RIGHTS = { write: true, notes: true, messages: false };

/** A home computer joined to `p`'s account at H. `allow` gives its permission as the approval page does; `ask` is a call of it. */
async function homeComputer(p: MovePerson, name: string) {
  const id = `hc_${randomBytes(8).toString('hex')}`;
  const node = `aimeat-desk-${id.slice(3, 9)}`;
  const keys = await generateKeyPair();
  const peer = { nodeId: node, url: homeUrlOf(id), publicKey: keys.publicKey, status: 'active', tier: 'home' } as PeerInfo;
  w.peersH.set(node, peer);
  const at = new Date().toISOString();
  await recordPeerOrigin(w.h, { nodeId: node, source: 'home-computer', by: p.h, url: peer.url, publicKey: keys.publicKey, requestedAt: at } as never);
  await homeComputers(w.h).update(p.h, id, () => ({ id, name, node_id: node, approved_at: at }));
  const account = { ghii: `${p.name}@${node}`, created_at: '2026-01-01T00:00:00.000Z' };
  const allow = async () => {
    const r = { to: w.H, node_id: node, ...account, at: new Date().toISOString() };
    const caller = callerFromAuth({ sub: p.name, owner: p.name, roles: ['owner'], scopes: [] }, w.H, w.h);
    return approveHomeAccount(w.depsH(), caller, encodeAccountRequest({ ...r, signature: await sign(keys.privateKey, accountRequestText(r)) }), RIGHTS);
  };
  const ask = () => homeAccountFor(w.depsH(), peer, { ...account, tool: 'aimeat_workspace_read' });
  return { allow, ask };
}

async function connected(principal: string, status = 'active'): Promise<string> {
  const id = randomUUID();
  const at = new Date().toISOString();
  await w.h.createConnection({
    id, principal, mode: 'personal', provider: 'fake', instance: null, accountLabel: id, externalId: id, credential: 'iv:tag:ct',
    credentialShape: 'oauth2', scopes: [], expiresAt: null, status, lastOkAt: null, lastError: null, providerClientId: null, createdAt: at, updatedAt: at,
  } as never);
  return id;
}
async function scheduledPost(owner: string, connection: string, extra: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  const at = new Date().toISOString();
  await w.h.createScheduledJob({
    id, name: id, type: 'connections-publish', cron: '0 9 * * 2', enabled: true, ownerScope: owner, createdBy: owner,
    input: { connection_id: connection }, createdAt: at, updatedAt: at, ...extra,
  } as never);
  return id;
}

const confirm = async (p: MovePerson) => {
  const asked = await startMoveIn(w.depsN(), p.n);
  if (!asked.ok) throw new Error(asked.code);
  const out = await confirmMoveOut(w.depsH(), p.h, { request_id: asked.move.request_id });
  if (!out.ok) throw new Error(out.code);
  await w.arrives(p, 'done');
  return out;
};

describe('a home computer that may act in the account', () => {
  it('may not after a home move, the answer says so, and the person can allow it again', async () => {
    const alice = await w.person('alice');
    const desk = await homeComputer(alice, 'Desk');
    expect((await desk.ask()).ok).toBe(false);
    expect((await desk.allow()).ok).toBe(true);
    expect((await desk.ask()).ok).toBe(true);
    const out = await confirm(alice);
    expect(await desk.ask()).toMatchObject({ ok: false, status: 403, code: 'HOME_ACCOUNT_NOT_CONNECTED' });
    expect(out.left.home_computers_ended).toEqual(['Desk']);
    expect(out.left.note).toContain('Desk');
    expect((await getMoveIn(w.n, alice.id))?.left).toMatchObject({ node_id: w.H, home_computers_ended: ['Desk'] });
    // The computer is still joined, and the person gives the permission again.
    expect((await desk.allow()).ok).toBe(true);
    expect((await desk.ask()).ok).toBe(true);
  });

  it('may not after a move with the move key either', async () => {
    const bob = await w.person('bob');
    const { privateKey } = await createMoveKey(w.h, w.depsH().config, bob.h);
    const desk = await homeComputer(bob, 'Attic');
    await desk.allow();
    const own = await connected(bob.h);
    await scheduledPost(bob.h, own);
    // The new home tells the old one, and its answer goes on the person's record there.
    const heard = vi.fn();
    const before = hub.fn!;
    hub.fn = async (...a) => {
      const [, to, kind, body] = a as [unknown, PeerInfo, string, Record<string, unknown>];
      if (kind !== 'person-moved' || to.nodeId !== w.H) return before(...a);
      const out = await receivePersonMoved(w.depsH(), { node: w.N, kind, body } as never) as Record<string, unknown>;
      heard();
      return out.ok ? { ok: true, data: out } : out;
    };
    try {
      expect((await moveWithKey(w.depsN(), bob.n, { move_key: privateKey, log: await storedHomeLog(w.h, bob.h) })).ok).toBe(true);
      await vi.waitFor(async () => { expect((await getMoveIn(w.n, bob.id))?.left).toBeTruthy(); });
    } finally { hub.fn = before; }
    expect(heard).toHaveBeenCalledTimes(1);
    expect(await desk.ask()).toMatchObject({ ok: false, status: 403, code: 'HOME_ACCOUNT_NOT_CONNECTED' });
    expect((await getMoveIn(w.n, bob.id))?.left).toMatchObject({ connected_accounts: 1, scheduled_posts: 1, home_computers_ended: ['Attic'] });
  });

  it('may again after a closing and an opening of the account', async () => {
    const carol = await w.person('carol');
    const desk = await homeComputer(carol, 'Study');
    await desk.allow();
    await deactivateOwner(w.h, 'carol', 'operator-test');
    expect(await desk.ask()).toMatchObject({ ok: false, status: 403, code: 'ACCOUNT_DISABLED' });
    await reactivateOwner(w.h, 'carol');
    expect((await desk.ask()).ok).toBe(true);
  });
});

describe('connected accounts and scheduled posts', () => {
  it('are counted for the person before the move, in its answer and at the new home, and stay at the old one', async () => {
    const dave = await w.person('dave');
    const helper = await w.agent(w.h, 'dave', w.H, 'helper', ['connections:use']);
    const first = await connected(dave.h);
    await connected(dave.h);
    await connected(dave.h, 'revoked');
    await connected(helper);
    const post = await scheduledPost(dave.h, first);
    await scheduledPost(dave.h, first, { enabled: false });
    await scheduledPost(dave.h, first, { createdBy: helper, createdByAgent: true });
    const asked = await startMoveIn(w.depsN(), dave.n);
    if (!asked.ok) throw new Error(asked.code);
    const counts = { node_id: w.H, connected_accounts: 2, scheduled_posts: 1, agent_connected_accounts: 1, agent_scheduled_posts: 1 };
    expect((await moveStatus(w.depsH(), dave.h)).move_out).toMatchObject({ state: 'waiting', left: counts });
    const out = await confirmMoveOut(w.depsH(), dave.h, { request_id: asked.move.request_id });
    expect(out).toMatchObject({ ok: true, left: counts });
    await w.arrives(dave, 'done');
    const seen = (await moveStatus(w.depsN(), dave.n)).move_in!;
    expect(seen.left).toMatchObject(counts);
    expect(seen.left!.note).toContain(`They still work at ${w.H}`);
    // They are where they were, and a post the person removes there is gone from the count.
    expect((await w.h.listConnections({ principal: dave.h })).filter(c => c.status === 'active').length).toBe(2);
    expect((await w.h.getScheduledJob(post))?.enabled).toBe(true);
    await w.h.deleteScheduledJob(post);
    expect((await moveStatus(w.depsH(), dave.h)).move_out).toMatchObject({ state: 'done', left: { connected_accounts: 2, scheduled_posts: 0 } });
    const arrived = await confirmArrived(w.depsN(), dave.n);
    expect(arrived).toMatchObject({ ok: true, purged: true, left: { connected_accounts: 2, scheduled_posts: 0 } });
    expect((await w.h.listConnections({ principal: dave.h })).length).toBe(3);
  });

  it('say nothing when there are none, and an older home that answers nothing leaves the record without them', async () => {
    const erin = await w.person('erin');
    w.between['move-done'] = async (body, handler) => {
      const a = await handler(body);
      if (a.ok) { expect(a.data.left).toMatchObject({ connected_accounts: 0, scheduled_posts: 0, note: '' }); delete a.data.left; }
      return a;
    };
    await confirm(erin);
    expect(await getMoveIn(w.n, erin.id)).not.toHaveProperty('left');
  });
});

describe('a file the new home holds under the same key', () => {
  it('stays, and the moved one is named with its reason and kept at the old home; the others arrive', async () => {
    const frank = await w.person('frank');
    await w.file(w.h, frank.h, 'docs/plan.txt', Buffer.from('the plan of the old home'));
    await w.file(w.h, frank.h, 'docs/same.txt', Buffer.from('the same words'));
    await w.file(w.h, frank.h, 'docs/new.txt', Buffer.from('only there'));
    await w.file(w.n, frank.n, 'docs/plan.txt', Buffer.from('the plan of the new home'));
    await w.file(w.n, frank.n, 'docs/same.txt', Buffer.from('the same words'));
    await confirm(frank);
    expect(String((await w.n.getStorageFile(frank.n, 'docs/plan.txt'))?.data)).toBe('the plan of the new home');
    expect(String((await w.n.getStorageFile(frank.n, 'docs/new.txt'))?.data)).toBe('only there');
    const into = (await getMoveIn(w.n, frank.id))!;
    expect(into.not_moved?.filter(k => k.kind === 'file')).toEqual([{ owner: frank.h, key: 'docs/plan.txt', kind: 'file', why: 'held' }]);
    expect(into.counts).toMatchObject({ files: 2, refused: 0 });
    // The clean-up of the old home keeps the one that did not move.
    expect((await confirmArrived(w.depsN(), frank.n))).toMatchObject({ ok: true, purged: true });
    expect((await getMoveOut(w.h, frank.h))?.kept_back).toContainEqual({ owner: frank.h, key: 'docs/plan.txt', kind: 'file' });
    expect(String((await w.h.getStorageFile(frank.h, 'docs/plan.txt'))?.data)).toBe('the plan of the old home');
    expect(await w.h.getStorageFileMeta(frank.h, 'docs/new.txt')).toBeNull();
  });
});
