/**
 * @file test/unit/home-move-account.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a home move does to the account itself: the sign-ins, the approved backup
 *   computers, the sign-in policy and the erasure. Two nodes in one process, and a third where the
 *   person has a member account. Beside each: what stays, as it was.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/home-move-account.test.ts
 * @version-history
 *   2026-12-29 — A computer the old home's operator runs stays there (consumer accounts phase 9).
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 53).
 */
import { createHash, randomBytes } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const hub = vi.hoisted(() => ({ fn: null as null | ((...a: unknown[]) => Promise<unknown>) }));
vi.mock('../../src/services/identity-record/move-wire.js', async (orig) => {
  const real = await orig<typeof import('../../src/services/identity-record/move-wire.js')>();
  return { ...real, sendMove: (...a: unknown[]) => hub.fn!(...a) };
});

import { moveWorld, type MovePerson, type MoveWorld } from '../helpers/home-move-nodes.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { approveComputer, takeKey, verifyComputer } from '../../src/services/backup-computers/ops.js';
import { ensureMemberAccount } from '../../src/services/federation-accounts/account.js';
import { confirmMoveOut } from '../../src/services/identity/move-home.js';
import { moveStatus, startMoveIn } from '../../src/services/identity/move-new.js';
import { moveWithKey } from '../../src/services/identity/move-key.js';
import { getMoveIn, getMoveOut, movedAgent } from '../../src/services/identity-record/move-store.js';
import { receivePersonMoved } from '../../src/services/federation-accounts/moved-notice.js';
import { createMoveKey, homeLogOf, storedHomeLog } from '../../src/services/identity-record/person-store.js';
import { vouchedPerson } from '../../src/services/identity-record/person-vouch.js';
import { recordSections } from '../../src/services/owner-export/internal/erased-store-records.js';
import { addHostedComputer } from '../../src/services/operator/hosted-computers.js';
import { recordPlacement } from '../../src/services/connector/registry.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { deactivateOwner, reactivateOwner } from '../../src/services/owner/lifecycle.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import { hasIdentityProviderLink, hasStrongWayIn } from '../../src/services/sign-in/sign-in-policy.js';

const V = 'aimeat-account-visited';
let w: MoveWorld;
let v: Storage & { close(): void | Promise<void> };
beforeAll(async () => {
  w = await moveWorld('account');
  hub.fn = w.route;
  v = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof v;
  await v.setNodeKey(w.kh.publicKey, w.kh.privateKey);
}, 60_000);
afterAll(async () => { await w.close(); await v.close(); });

const depsV = () => ({ ...w.depsN(), storage: v, config: { ...w.depsN().config, nodeId: V, baseUrl: 'https://visited.test' } });

/** A computer the person approved, with its key, and a function that asks with that key as its requests do. */
async function backupComputer(storage: Storage, config: MoveWorld['depsH'] extends () => infer D ? (D extends { config: infer C } ? C : never) : never, owner: string) {
  const deps = { storage, config };
  const verifier = randomBytes(32).toString('base64url');
  const caller = callerFromAuth({ sub: owner, owner, roles: ['owner'], scopes: [] }, config.nodeId, storage);
  const a = await approveComputer(deps, caller, { name: 'Desk', challenge: createHash('sha256').update(verifier).digest('base64url') });
  if (!a.ok) throw new Error(a.message);
  const id = (a.data.computer as { id: string }).id;
  const k = await takeKey(deps, { owner, id }, { code: String(a.data.code), code_verifier: verifier });
  if (!k.ok) throw new Error(k.message);
  const authorization = `Bearer ${String(k.data.key)}`;
  return () => verifyComputer(deps, { authorization, owner, id });
}

let made = 0;
async function session(storage: Storage, owner: string, gaii: string): Promise<string> {
  const sessionId = `s-${++made}`;
  await storage.createSession({ sessionId, gaii, owner, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  return sessionId;
}
const live = async (storage: Storage, owner: string) => (await storage.listActiveSessions(owner)).map(s => s.sessionId);

/** The member account of `p` at the third node, signed in through H with the log it has now. */
async function visit(p: MovePerson): Promise<string> {
  const log = await homeLogOf(w.h, w.depsH().config, p.h);
  const peer = { nodeId: w.H, url: 'https://old.test', publicKey: w.kh.publicKey };
  const vouched = await vouchedPerson(depsV(), { peer, personId: p.id, ghii: p.h, log });
  if (!vouched.ok) throw new Error(vouched.code);
  return (await ensureMemberAccount(v, depsV().config, { nodeId: w.H }, { ghii: p.h, personId: p.id })).owner.name;
}

describe('an approved backup computer', () => {
  it('works until the person moves their home away, and no longer after it', async () => {
    const alice = await w.person('alice');
    const ask = await backupComputer(w.h, w.depsH().config, 'alice');
    expect((await ask()).ok).toBe(true);
    await w.move(alice);
    expect(await ask()).toMatchObject({ ok: false, status: 401, code: 'UNAUTHORIZED' });
  });

  it('ends at the old home when the person moved with their move key', async () => {
    const bob = await w.person('bob');
    const { privateKey } = await createMoveKey(w.h, w.depsH().config, bob.h);
    const ask = await backupComputer(w.h, w.depsH().config, 'bob');
    expect((await ask()).ok).toBe(true);
    const log = await storedHomeLog(w.h, bob.h);
    expect((await moveWithKey(w.depsN(), bob.n, { move_key: privateKey, log })).ok).toBe(true);
    const told = await receivePersonMoved(w.depsH(), { node: w.N, kind: 'person-moved', body: { log: await storedHomeLog(w.n, bob.n) } } as never);
    expect(told).toMatchObject({ ok: true, followed: true });
    expect(await ask()).toMatchObject({ ok: false, status: 401, code: 'UNAUTHORIZED' });
  });

  it('keeps its approval through a closing and a reopening of the account', async () => {
    await w.person('carol');
    const ask = await backupComputer(w.h, w.depsH().config, 'carol');
    await deactivateOwner(w.h, 'carol', 'operator-test');
    expect(await ask()).toMatchObject({ ok: false, status: 403, code: 'ACCOUNT_DISABLED' });
    await reactivateOwner(w.h, 'carol');
    expect((await ask()).ok).toBe(true);
  });
});

it('a computer the old home\'s operator runs stays there: its key and the keys on it do not move', async () => {
  const hilma = await w.person('hilma');
  const deps = { storage: w.h, config: { ...w.depsH().config, agentOperatorAnchors: true, connectTunnelEnabled: true } };
  const order = await addHostedComputer(deps, { operatorGhii: `keeper@${w.H}`, actorGaii: `shop#keeper@${w.H}` }, 'hilma', 'order-1', { public_key: randomBytes(32).toString('base64url') });
  if (!order.ok) throw new Error(order.code);
  await w.agent(w.h, 'hilma', w.H, 'hosted', ['memory:read']);
  await w.agent(w.h, 'hilma', w.H, 'mine', ['memory:read']);
  await recordPlacement(deps, 'hilma', ['hosted'], order.view.connector_id);
  await recordPlacement(deps, 'hilma', ['mine'], 'home-pc');
  await w.move(hilma);
  const there = Object.fromEntries((await w.n.getAgentsByOwner(hilma.nName)).map(a => [a.name, a.publicKey]));
  expect(Object.keys(there).sort()).toEqual(['hosted', 'mine']);
  expect(there.mine).toBe('pk-mine');
  expect(there.hosted!.length > 20 && there.hosted !== 'pk-hosted').toBe(true);
});

describe('the sign-in policy', () => {
  it('counts a member account as signed in by its home, and not the account whose home is here now', async () => {
    const dave = await w.person('dave');
    expect(hasIdentityProviderLink(await w.n.getGHII(dave.n))).toBe(true);
    await w.move(dave);
    const here = (await w.n.getGHII(dave.n))!;
    // What the move wrote is there, and none of it signs anybody in.
    expect(here.externalIdentities).toMatchObject({ person: dave.id });
    expect(hasIdentityProviderLink(here)).toBe(false);
    expect(await hasStrongWayIn(w.n, here)).toBe(false);
    // A provider link the person has beside them still counts, and so does the account at the old home.
    expect(hasIdentityProviderLink({ externalIdentities: { ...here.externalIdentities, entra: 'x' } })).toBe(true);
    expect(hasIdentityProviderLink(await w.h.getGHII(dave.h))).toBe(true);
    expect(hasIdentityProviderLink({ externalIdentities: { person: 'p', federation_since: 's', federation_former: 'a@b', federation_addresses: 'a@b,c@d' } })).toBe(false);
  });
});

describe('a sign-in the former home vouched for', () => {
  it('ends in a member account when the person moved with their move key; its agent and its access token stay', async () => {
    const erin = await w.person('erin');
    const { privateKey } = await createMoveKey(w.h, w.depsH().config, erin.h);
    const account = await visit(erin);
    const own = await session(v, account, `${account}@${V}`);
    const helper = await w.agent(v, account, V, 'helper', ['memory:read']);
    const agents = await session(v, account, helper);
    await v.createPat({
      id: 'pat-erin', tokenHash: 'pat-erin-hash', label: 'mine', owner: account, scopes: [], grantOwner: true, grantOperator: false,
      readOwnerData: false, gaii: `${account}@${V}`, createdAt: new Date().toISOString(), expiresAt: null, lastUsedAt: null, revoked: false,
    } as never);

    expect((await moveWithKey(w.depsN(), erin.n, { move_key: privateKey, log: await storedHomeLog(w.h, erin.h) })).ok).toBe(true);
    const told = await receivePersonMoved(depsV(), { node: w.N, kind: 'person-moved', body: { log: await storedHomeLog(w.n, erin.n) } } as never);
    expect(told).toMatchObject({ ok: true, followed: true });
    expect((await v.getOwner(account))?.managedBy).toBe(`federation:${w.N}`);
    expect(await live(v, account)).toEqual([agents]);
    expect(own).not.toBe(agents);
    expect(await v.getAgent(helper)).not.toBeNull();
    expect((await v.listPats(account, { includeRevoked: true })).find(p => p.id === 'pat-erin')?.revoked).toBe(false);
  });

  it('ends on the new home as well, except the session the person moved from', async () => {
    const ines = await w.person('ines');
    const { privateKey } = await createMoveKey(w.h, w.depsH().config, ines.h);
    const keep = await session(w.n, ines.nName, ines.n);
    await session(w.n, ines.nName, ines.n);
    expect((await moveWithKey(w.depsN(), ines.n, { move_key: privateKey, log: await storedHomeLog(w.h, ines.h) }, keep)).ok).toBe(true);
    expect(await live(w.n, ines.nName)).toEqual([keep]);
  });

  it('stays when the old home itself confirmed the move', async () => {
    const frank = await w.person('frank');
    const account = await visit(frank);
    const own = await session(v, account, `${account}@${V}`);
    await w.move(frank);
    const told = await receivePersonMoved(depsV(), { node: w.H, kind: 'person-moved', body: { log: await homeLogOf(w.h, w.depsH().config, frank.h) } } as never);
    expect(told).toMatchObject({ ok: true, followed: true });
    expect((await v.getOwner(account))?.managedBy).toBe(`federation:${w.N}`);
    expect(await live(v, account)).toEqual([own]);
  });
});

describe('a person who comes back to the home they moved from', () => {
  it('acts with their agents there again, and no record of the earlier move is left', async () => {
    const gina = await w.person('gina');
    const helper = await w.agent(w.h, 'gina', w.H, 'helper', ['memory:read']);
    const { privateKey } = await createMoveKey(w.h, w.depsH().config, gina.h);
    const asked = await startMoveIn(w.depsN(), gina.n);
    if (!asked.ok) throw new Error(asked.code);
    expect((await confirmMoveOut(w.depsH(), gina.h, { request_id: asked.move.request_id, move_key: privateKey })).ok).toBe(true);
    await w.arrives(gina, 'done');
    expect(await movedAgent(w.h, gina.h, helper)).toBe(`helper#${gina.nName}@${w.N}`);

    const back = await moveWithKey(w.depsH(), gina.h, { move_key: privateKey, log: await storedHomeLog(w.n, gina.n) });
    expect(back.ok).toBe(true);
    expect((await w.h.getOwner('gina'))?.managedBy ?? null).toBeNull();
    expect(await getMoveOut(w.h, gina.h)).toBeNull();
    expect(await movedAgent(w.h, gina.h, helper)).toBeNull();
  });
});

describe('an erased account', () => {
  it('had the records of its moves in the export', async () => {
    const jane = await w.person('jane');
    await w.move(jane);
    const exported = async (deps: { storage: Storage; config: never }, who: { name: string; ghii: string }) => {
      for await (const [key, value] of recordSections(deps as never, { ...who, agents: [] } as never)) if (key === 'person_log') return value as { moves: { move_out: unknown; move_in: unknown[] } };
      throw new Error('no person_log section');
    };
    expect((await exported(w.depsH() as never, { name: 'jane', ghii: jane.h })).moves.move_out).toMatchObject({ to: { node_id: w.N } });
    expect((await exported(w.depsN() as never, { name: jane.nName, ghii: jane.n })).moves.move_in).toMatchObject([{ from: { node_id: w.H } }]);
  });

  it('takes those records with it, so the next holder of the name reads nothing of them', async () => {
    const hank = await w.person('hank');
    await w.move(hank);
    expect(await getMoveOut(w.h, hank.h)).not.toBeNull();
    expect(await getMoveIn(w.n, hank.id)).not.toBeNull();
    const old = await eraseOwner(w.h, w.H, 'hank', w.depsH().config);
    expect(old.deletionLog).toContain('person_log');
    await eraseOwner(w.n, w.N, hank.nName, w.depsN().config);
    expect(await getMoveOut(w.h, hank.h)).toBeNull();
    expect(await getMoveIn(w.n, hank.id)).toBeNull();
    // Somebody else registers the freed name.
    await provisionOwner(w.h, w.depsH().config, { via: 'provisioning', username: 'hank', displayName: 'hank', noWelcomeBonus: true });
    expect(await moveStatus(w.depsH(), hank.h)).toMatchObject({ move_out: null });
  });
});
