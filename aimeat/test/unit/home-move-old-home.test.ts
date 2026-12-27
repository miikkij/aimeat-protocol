/**
 * @file test/unit/home-move-old-home.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The old home's side of a home move (services/identity/move-home.ts, move-files.ts).
 *   Two nodes in one process: what belongs to a shared place, and credentials, neither leave nor go
 *   at the clean-up; only the person's present home reads pages, and none after the move is done; a
 *   confirmation names the move it confirms when another request took its place; and two acts on one
 *   record at the same moment end as one of them.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/home-move-old-home.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 53).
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
import { generateKeyPair } from '../../src/auth/keypair.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { cancelMoveOut, confirmMoveOut, filesOfMove, moveDone, moveRound, receiveMoveRequest, recordsPage } from '../../src/services/identity/move-home.js';
import { confirmArrived, moveStatus, startMoveIn } from '../../src/services/identity/move-new.js';
import { getMoveOut } from '../../src/services/identity-record/move-store.js';
import { forgetHomeLog } from '../../src/services/identity-record/person-store.js';

const M = 'aimeat-stays-third';
let w: MoveWorld;
let thirdKey = '';
beforeAll(async () => {
  w = await moveWorld('stays');
  hub.fn = w.route;
  thirdKey = (await generateKeyPair()).publicKey;
  w.peersH.set(M, { nodeId: M, url: 'https://third.test', publicKey: thirdKey, status: 'active', tier: 'member' } as PeerInfo);
}, 60_000);
afterAll(async () => { await w.close(); });
beforeEach(() => { for (const k of Object.keys(w.between)) delete w.between[k]; });

const from = (node: string, kind: string, body: Record<string, unknown>) => ({ node, kind, body: { ...body, kind } }) as never;
/** A request of the third node, for the same person. */
const thirdAsks = (p: MovePerson, id: string) => receiveMoveRequest(w.depsH(), from(M, 'move-request', {
  request_id: id, person_id: p.id, ghii: p.h, to: { node_id: M, url: 'https://third.test', key: thirdKey, ghii: `fxthird@${M}` },
}));
const start = async (p: MovePerson): Promise<string> => {
  const out = await startMoveIn(w.depsN(), p.n);
  if (!out.ok) throw new Error(out.code);
  return out.move.request_id;
};

const ROW = 'organism.org-1.w.ws-1.shared.notes.n-1.published';
const MANIFEST = 'organism.org-1.w.ws-1.meta.manifest';

describe('what belongs to a shared place, and a credential', () => {
  it('neither leaves the old home nor goes at the clean-up; the person is told what to store again, and their own things move', async () => {
    const alice = await w.person('alice');
    const helper = await w.agent(w.h, 'alice', w.H, 'helper', ['memory:read']);
    await w.put(w.h, alice.h, 'notes.own', { t: 1 });
    await w.put(w.h, alice.h, MANIFEST, { name: 'Garden team' }, { visibility: 'organism:org-1' });
    await w.put(w.h, alice.h, ROW, { t: 'team', files: { cover: 'pics/cover.png' } }, { visibility: 'workspace' });
    await w.put(w.h, helper, 'organism.org-1.w.ws-1.shared.notes.n-2.published', { t: 'agent' });
    await w.put(w.h, alice.h, 'openrouter.apikey', 'sk-own');
    await w.file(w.h, alice.h, 'docs/own.txt', Buffer.from('mine'));
    await w.file(w.h, alice.h, 'places/plan.txt', Buffer.from('team plan'), { visibility: 'workspace' });
    await w.file(w.h, alice.h, 'pics/cover.png', Buffer.from('cover'), { visibility: 'public' });

    const sent: string[] = [];
    for (const kind of ['move-records', 'move-files']) {
      w.between[kind] = async (body, handler) => {
        const page = await handler(body);
        if (page.ok) sent.push(...((page.data.records ?? page.data.files) as Array<{ key: string }>).map(r => r.key));
        return page;
      };
    }
    await w.move(alice);
    expect(sent).toContain('notes.own');
    expect(sent).toContain('docs/own.txt');
    expect(sent.filter(k => k.startsWith('organism.') || k === 'openrouter.apikey' || k === 'places/plan.txt')).toEqual([]);

    const told = (await moveStatus(w.depsN(), alice.n)).move_in as unknown as { not_moved: Array<{ key: string; why: string }> };
    // A record the new home has already with its own value (its onboarding) is told as `held`; it is not under test here.
    expect(told.not_moved.filter(k => k.why !== 'held').map(k => `${k.why} ${k.key}`).sort()).toEqual(['place places/plan.txt', 'secret openrouter.apikey']);

    // The person confirms at the new home that everything arrived.
    expect((await confirmArrived(w.depsN(), alice.n)).ok).toBe(true);
    expect((await getMoveOut(w.h, alice.h))?.purged_at).toBeTruthy();
    const left = (await w.h.listMemory(alice.h)).map(r => r.key);
    expect(left).toEqual(expect.arrayContaining([MANIFEST, ROW, 'openrouter.apikey']));
    expect(left).not.toContain('notes.own');
    expect(await w.h.getMemory(helper, 'organism.org-1.w.ws-1.shared.notes.n-2.published')).not.toBeNull();
    expect(await w.h.getStorageFileMeta(alice.h, 'places/plan.txt')).not.toBeNull();
    // The public file a team's page shows is still there, and the person's own file is gone.
    expect(await w.h.getStorageFileMeta(alice.h, 'pics/cover.png')).not.toBeNull();
    expect(await w.h.getStorageFileMeta(alice.h, 'docs/own.txt')).toBeNull();
    expect((await w.n.getStorageFileMeta(alice.n, 'pics/cover.png'))?.size).toBe(5);
  });

  it('is counted before the person asks, so they know what to store again', async () => {
    const bob = await w.person('bob');
    await w.put(w.h, bob.h, 'notes.own', { t: 1 });
    await w.put(w.h, bob.h, 'openrouter.apikey', 'sk-own');
    await w.put(w.h, bob.h, MANIFEST, { name: 'team' });
    await start(bob);
    const out = (await moveStatus(w.depsH(), bob.h)).move_out as unknown as { leaving: { records: number; secrets: string[] } };
    expect(out.leaving.secrets).toEqual(['openrouter.apikey']);
    expect(out.leaving.records).toBeGreaterThanOrEqual(1);
    expect(out.leaving.records).toBeLessThan((await w.h.getMemoryTotals(bob.h)).keys);
  });
});

describe('a page of a moved person', () => {
  it('is given to their present home while the move is under way, and to nobody after it', async () => {
    const carol = await w.person('carol');
    await w.put(w.h, carol.h, 'notes.own', { t: 1 });
    let during: Record<string, unknown> | null = null;
    w.between['move-records'] = async (body, handler) => { const page = await handler(body); if (page.ok) during = page.data; return page; };
    const request_id = await start(carol);
    expect((await confirmMoveOut(w.depsH(), carol.h, { request_id })).ok).toBe(true);
    await w.arrives(carol, 'done');
    expect(during).not.toBeNull();
    const ask = { request_id, person_id: carol.id, source: 0, after: null };
    const records = await recordsPage(w.depsH(), from(w.N, 'move-records', ask));
    expect(records).toMatchObject({ ok: false, status: 404, code: 'NO_MOVE' });
    const files = await filesOfMove(w.depsH(), from(w.N, 'move-files', { ...ask, key: null, offset: 0 }));
    expect(files).toMatchObject({ ok: false, status: 404, code: 'NO_MOVE' });
  });

  it('is refused to a home the person has left since, and so is its clean-up', async () => {
    const dave = await w.person('dave');
    await w.put(w.h, dave.h, 'notes.own', { t: 1 });
    // The new home does not hear the confirmation, so the move stays under way.
    w.between['move-confirmed'] = async () => ({ ok: false, status: 502, code: 'NODE_UNREACHABLE', message: 'later' });
    const request_id = await start(dave);
    expect((await confirmMoveOut(w.depsH(), dave.h, { request_id })).ok).toBe(true);
    const ask = { request_id, person_id: dave.id, source: 0, after: null };
    expect(await recordsPage(w.depsH(), from(w.N, 'move-records', ask))).toMatchObject({ ok: true });
    // The person moved on: this account is a member account of a third node now.
    await w.h.updateOwner('dave', { managedBy: `federation:${M}` });
    expect(await recordsPage(w.depsH(), from(w.N, 'move-records', ask))).toMatchObject({ ok: false, status: 404, code: 'NO_MOVE' });
    expect(await moveDone(w.depsH(), from(w.N, 'move-done', { request_id, person_id: dave.id, purge: true }))).toMatchObject({ ok: false, status: 404, code: 'NO_MOVE' });
    expect(await w.h.getMemory(dave.h, 'notes.own')).not.toBeNull();
  });
});

describe('the confirmation of a move', () => {
  it('without an id confirms the one move that waits', async () => {
    const erin = await w.person('erin');
    await start(erin);
    expect(await confirmMoveOut(w.depsH(), erin.h, {})).toMatchObject({ ok: true, told_new_home: true });
    await w.arrives(erin, 'done');
  });

  it('without an id is refused when another node\'s request took the place of the one that waited, and the person reads which', async () => {
    const frank = await w.person('frank');
    await start(frank);
    expect(await thirdAsks(frank, 'mv-third-0001')).toMatchObject({ ok: true, state: 'waiting', request_id: 'mv-third-0001' });
    const waits = (await moveStatus(w.depsH(), frank.h)).move_out as unknown as { request_id: string; to: { node_id: string }; replaced?: { node_id: string } };
    expect(waits).toMatchObject({ request_id: 'mv-third-0001', to: { node_id: M }, replaced: { node_id: w.N } });
    const blind = await confirmMoveOut(w.depsH(), frank.h, {});
    expect(blind).toMatchObject({ ok: false, status: 409, code: 'MOVE_REPLACED' });
    expect(blind.ok === false && blind.message).toContain('mv-third-0001');
    expect((await getMoveOut(w.h, frank.h))?.state).toBe('waiting');
    expect((await w.h.getOwner('frank'))?.managedBy ?? null).toBeNull();
    // With the id of the move they mean, it is theirs to confirm; the route to the third node is not in this test.
    expect(await confirmMoveOut(w.depsH(), frank.h, { request_id: 'mv-third-0001' })).toMatchObject({ ok: true });
    expect((await w.h.getOwner('frank'))?.managedBy).toBe(`federation:${M}`);
  });

  it('is not written over by a request that arrives at the same moment', async () => {
    const gina = await w.person('gina');
    const request_id = await start(gina);
    // The confirmation lands between the first read of the record and the write of the request.
    const real = w.h.getMemory.bind(w.h);
    let once = true;
    const spy = vi.spyOn(w.h, 'getMemory').mockImplementation(async (owner, key) => {
      const read = await real(owner, key);
      if (once && key === `move-out.${gina.h}`) {
        once = false;
        expect((await confirmMoveOut(w.depsH(), gina.h, { request_id })).ok).toBe(true);
      }
      return read;
    });
    const asked = await thirdAsks(gina, 'mv-third-0002');
    spy.mockRestore();
    expect(once).toBe(false);
    expect(asked).toMatchObject({ ok: false, status: 409, code: 'MOVE_CONFIRMED' });
    const kept = await getMoveOut(w.h, gina.h);
    expect(kept).toMatchObject({ request_id, to: { node_id: w.N } });
    expect(['confirmed', 'done']).toContain(kept?.state);
    await w.arrives(gina, 'done');
  });

  it('is not taken away by a refusal of the person at the same moment', async () => {
    const hank = await w.person('hank');
    const request_id = await start(hank);
    const real = w.h.getMemory.bind(w.h);
    let once = true;
    const spy = vi.spyOn(w.h, 'getMemory').mockImplementation(async (owner, key) => {
      const read = await real(owner, key);
      if (once && key === `move-out.${hank.h}`) {
        once = false;
        expect((await confirmMoveOut(w.depsH(), hank.h, { request_id })).ok).toBe(true);
      }
      return read;
    });
    const refused = await cancelMoveOut(w.depsH(), hank.h);
    spy.mockRestore();
    expect(refused).toMatchObject({ ok: false, status: 404, code: 'NO_MOVE' });
    expect((await getMoveOut(w.h, hank.h))?.request_id).toBe(request_id);
    await w.arrives(hank, 'done');
  });
});

describe('the round', () => {
  it('drops the record of a person who does not hold the name any more, and keeps the holder\'s own', async () => {
    const ivy = await w.person('ivy');
    const jane = await w.person('jane');
    await start(ivy);
    await start(jane);
    // The name went to somebody else, whose identifier is another one.
    await w.h.updateGHII(ivy.h, { externalIdentities: { person: 'pid-of-somebody-else' } });
    expect(await forgetHomeLog(w.h, ivy.h)).toBe(true);
    await moveRound(w.depsH());
    expect(await getMoveOut(w.h, ivy.h)).toBeNull();
    expect((await getMoveOut(w.h, jane.h))?.state).toBe('waiting');
  });
});
