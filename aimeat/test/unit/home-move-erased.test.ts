/**
 * @file test/unit/home-move-erased.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a home move leaves behind an erased account, and which sign-ins it ends at a third
 *   node: the copy that runs while its person erases the account at the new home, the move records in
 *   the bin after an erasure, and a member account's session when the old home confirmed the move of a
 *   person who has a move key.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/home-move-erased.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (change-prover, security review portion 53).
 */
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
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { ensureMemberAccount } from '../../src/services/federation-accounts/account.js';
import { confirmMoveOut } from '../../src/services/identity/move-home.js';
import { startMoveIn } from '../../src/services/identity/move-new.js';
import { receivePersonMoved } from '../../src/services/federation-accounts/moved-notice.js';
import { createMoveKey, homeLogOf, PERSON_GAII } from '../../src/services/identity-record/person-store.js';
import { vouchedPerson } from '../../src/services/identity-record/person-vouch.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { sweepAfterCommit } from '../../src/services/owner/internal/erasure-sweeps.js';

const V = 'aimeat-prover-visited';
let w: MoveWorld;
let v: Storage & { close(): void | Promise<void> };
beforeAll(async () => {
  w = await moveWorld('prover');
  hub.fn = w.route;
  v = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof v;
  await v.setNodeKey(w.kh.publicKey, w.kh.privateKey);
}, 60_000);
afterAll(async () => { await w.close(); await v.close(); });
beforeEach(() => { for (const k of Object.keys(w.between)) delete w.between[k]; });

const settle = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('an account erased at the new home while its records are copied there', () => {
  it('holds nothing of the person after the erasure', async () => {
    const alice = await w.person('alice');
    await w.put(w.h, alice.h, 'notes.diary', { t: 'private words' });
    await w.file(w.h, alice.h, 'letters/one.txt', Buffer.from('a private letter'));
    // The account's creation writes this marker beside its answer (provisioning.ts); a person erases later.
    await vi.waitFor(async () => { expect(await w.n.getMemory(alice.n, 'onboarding.track')).toBeTruthy(); }, { timeout: 20_000 });
    const erased: { left?: number } = {};
    // The page is on its way when the person erases their account here; the erasure runs to its end first.
    w.between['move-records'] = async (body, handler) => {
      const page = await handler(body);
      if (erased.left === undefined) {
        const out = await eraseOwner(w.n, w.N, alice.nName, w.depsN().config);
        expect(out.deletionLog.length).toBeGreaterThan(0);
        erased.left = (await w.n.listMemory(alice.n)).length;
      }
      return page;
    };
    const asked = await startMoveIn(w.depsN(), alice.n);
    if (!asked.ok) throw new Error(asked.code);
    expect((await confirmMoveOut(w.depsH(), alice.h, { request_id: asked.move.request_id })).ok).toBe(true);
    await vi.waitFor(() => { expect(erased.left).toBe(0); }, { timeout: 10_000 });
    await settle(1500);

    expect(await w.n.getOwner(alice.nName)).toBeNull();
    // The namespace is the next holder's of the name: what is here, they read as their own.
    const records = (await w.n.listMemory(alice.n)).map(r => r.key);
    const files = (await w.n.listStorageFiles(alice.n)).map(f => f.key);
    expect({ records, files }).toEqual({ records: [], files: [] });
  });

  it('a file that landed beside the erasure goes with the sweep after it, and the next holder keeps theirs', async () => {
    const dora = await w.person('dora');
    const kim = await w.person('kim');
    await w.file(w.n, kim.n, 'kept.txt', Buffer.from('of the holder'), { createdAt: new Date(Date.now() + 1).toISOString() });
    // Nobody holds Dora's name now. Kim's account was made before the file, so the file is the holder's.
    await w.n.deleteOwner(dora.nName);
    await w.file(w.n, dora.n, 'late.txt', Buffer.from('landed late'));
    const sweep = async (name: string, ghii: string): Promise<string[]> => {
      const outcome = { failed: [] as string[], deletionLog: [] as string[] };
      await sweepAfterCommit(w.n, { nodeId: w.N, name, ghii, agents: [], heldNotices: [] }, outcome);
      expect(outcome.failed).not.toContain('files_after_commit');
      return outcome.deletionLog;
    };
    expect(await sweep(dora.nName, dora.n)).toContain('files_after_commit:1');
    expect(await w.n.listStorageFiles(dora.n)).toEqual([]);
    await sweep(kim.nName, kim.n);
    expect((await w.n.listStorageFiles(kim.n)).map(f => f.key)).toEqual(['kept.txt']);
  });
});

describe('the records of a home move after an erasure', () => {
  it('are gone for good, not in the bin', async () => {
    const bob = await w.person('bob');
    await w.agent(w.h, 'bob', w.H, 'helper', ['memory:read']);
    await w.move(bob);
    await eraseOwner(w.h, w.H, 'bob', w.depsH().config);
    await eraseOwner(w.n, w.N, bob.nName, w.depsN().config);
    const binned = async (s: Storage) => (await s.listDeletedMemory(PERSON_GAII)).filter(r => /^move-(in|out)\./.test(r.key) && JSON.stringify(r.value).includes(bob.h)).map(r => r.key);
    expect({ old: await binned(w.h), new: await binned(w.n) }).toEqual({ old: [], new: [] });
  });
});

describe('a sign-in at a third node, when the old home confirmed the move', () => {
  const visit = async (p: MovePerson): Promise<string> => {
    const deps = { ...w.depsN(), storage: v, config: { ...w.depsN().config, nodeId: V, baseUrl: 'https://visited.test' } };
    const log = await homeLogOf(w.h, w.depsH().config, p.h);
    const vouched = await vouchedPerson(deps, { peer: { nodeId: w.H, url: 'https://old.test', publicKey: w.kh.publicKey }, personId: p.id, ghii: p.h, log });
    if (!vouched.ok) throw new Error(vouched.code);
    return (await ensureMemberAccount(v, deps.config, { nodeId: w.H }, { ghii: p.h, personId: p.id })).owner.name;
  };

  it.each([['with no move key', false], ['with a move key', true]])('stays for a person %s', async (_label, withKey) => {
    const p = await w.person(withKey ? 'carol' : 'dave');
    const key = withKey ? (await createMoveKey(w.h, w.depsH().config, p.h)).privateKey : undefined;
    const account = await visit(p);
    const sessionId = `s-${account}`;
    await v.createSession({ sessionId, gaii: `${account}@${V}`, owner: account, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    const asked = await startMoveIn(w.depsN(), p.n);
    if (!asked.ok) throw new Error(asked.code);
    const confirmed = await confirmMoveOut(w.depsH(), p.h, { request_id: asked.move.request_id, ...(key ? { move_key: key } : {}) });
    expect(confirmed.ok).toBe(true);
    await w.arrives(p, 'done');
    // The old home tells the node, as tellPeers does after its person confirmed there.
    const told = await receivePersonMoved({ storage: v, config: { nodeId: V } }, { node: w.H, kind: 'person-moved', body: { log: await homeLogOf(w.h, w.depsH().config, p.h) } } as never);
    expect(told).toMatchObject({ ok: true, followed: true });
    expect((await v.listActiveSessions(account)).map(s => s.sessionId)).toEqual([sessionId]);
  });
});
