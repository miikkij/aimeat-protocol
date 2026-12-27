/**
 * @file test/unit/home-move-arrivals.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a new home takes from an old one when a person moves (services/identity/
 *   move-new.ts, move-files.ts, moved-record.ts). Two nodes in one process: a record passes the
 *   rules of a write by hand, a file is sized before it is kept, the pages come to an end, the
 *   agents are the ones the person's log names, the consents are the two kinds a move carries, the
 *   morsels are added once, and a copy that stopped goes on. Beside each: the person's own things
 *   still arrive.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/home-move-arrivals.test.ts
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

import { moveWorld, type MoveWorld } from '../helpers/home-move-nodes.js';
import { confirmMoveOut, moveRound } from '../../src/services/identity/move-home.js';
import { moveStatus, receiveMoveConfirmed, startMoveIn } from '../../src/services/identity/move-new.js';
import { getMoveIn, getMoveOut, putMoveIn } from '../../src/services/identity-record/move-store.js';

let w: MoveWorld;
beforeAll(async () => {
  w = await moveWorld('arrive', { n: { storageMaxFileSizeMb: 1, storageQuotaMb: 2, memoryQuotaMb: 1 } });
  hub.fn = w.route;
}, 60_000);
afterAll(async () => { await w.close(); });
beforeEach(() => { for (const k of Object.keys(w.between)) delete w.between[k]; });

const records = async (owner: string) => (await w.n.listMemory(owner)).filter(r => !r.key.startsWith('notif.'));
const names = (list: Array<{ key: string }> | undefined) => (list ?? []).map(k => k.key).sort();

describe('a record of a move', () => {
  it('is taken by the rules of a write by hand: a shared place, a service\'s own record and a credential stay at the old home, and the person is told', async () => {
    const alice = await w.person('alice');
    await w.put(w.h, alice.h, 'notes.own', { t: 'mine' }, { tags: ['garden', 'patch'], visibility: 'public' });
    // An old home that sends more than this code does.
    const extra = [
      { key: 'organism.org-1.w.ws-1.meta.manifest', value: { name: 'taken over' } },
      { key: 'commerce.hold.1', value: { amount: 5 } },
      { key: 'notif.2026', value: { title: 'made up' } },
      { key: 'openrouter.apikey', value: 'sk-0' },
      { key: 'agents.helper#alice@x.settings', value: {} },
    ];
    w.between['move-records'] = async (body, handler) => {
      const page = await handler(body);
      if (page.ok && !body.after && !body.source) {
        (page.data.records as unknown[]).push(...extra.map(e => ({ owner: alice.h, visibility: 'public', tags: [], ttl_hours: null, created_at: new Date().toISOString(), ...e })));
      }
      return page;
    };
    await w.move(alice);
    const here = await records(alice.n);
    expect(here.find(r => r.key === 'notes.own')).toMatchObject({ value: { t: 'mine' }, tags: ['garden', 'patch'], visibility: 'public' });
    for (const e of extra) expect(here.map(r => r.key), e.key).not.toContain(e.key);
    // The old home keeps each of them, and the person at the new home reads which.
    expect(names((await getMoveOut(w.h, alice.h))?.kept_back)).toEqual(expect.arrayContaining(extra.map(e => e.key)));
    const seen = (await moveStatus(w.depsN(), alice.n)).move_in as unknown as { not_moved?: Array<{ key: string }>; counts: { refused: number } };
    expect(names(seen.not_moved)).toEqual(expect.arrayContaining(extra.map(e => e.key)));
    expect(seen.counts.refused).toBeGreaterThanOrEqual(extra.length);
  });

  it('keeps no audience of the old home, and its tags are words', async () => {
    const bob = await w.person('bob');
    await w.put(w.h, bob.h, 'notes.group', { t: 1 }, { visibility: 'group', groupId: 'g-1' });
    await w.put(w.h, bob.h, 'notes.org', { t: 2 }, { visibility: 'organism:org-1' });
    await w.put(w.h, bob.h, 'notes.owner', { t: 3 }, { visibility: 'owner' });
    w.between['move-records'] = async (body, handler) => {
      const page = await handler(body);
      if (page.ok) for (const r of page.data.records as Array<Record<string, unknown>>) if (r.key === 'notes.owner') r.tags = ['ok', { a: 1 }, 7, 'x'.repeat(500)];
      return page;
    };
    await w.move(bob);
    const here = await records(bob.n);
    expect(here.find(r => r.key === 'notes.group')?.visibility).toBe('private');
    expect(here.find(r => r.key === 'notes.org')?.visibility).toBe('private');
    expect(here.find(r => r.key === 'notes.owner')).toMatchObject({ visibility: 'owner', tags: ['ok'] });
  });
});

describe('the pages of a move', () => {
  it('end when the old home sends the same place again, and nothing is removed there', async () => {
    const carol = await w.person('carol');
    await w.put(w.h, carol.h, 'notes.one', { t: 1 });
    let asked = 0;
    w.between['move-records'] = async (body, handler) => {
      asked++;
      const page = await handler(body);
      return asked < 200 && page.ok ? { ok: true, data: { records: [], next: { source: 0, after: 'zz' } } } : page;
    };
    const start = await startMoveIn(w.depsN(), carol.n);
    if (!start.ok) throw new Error(start.code);
    expect((await confirmMoveOut(w.depsH(), carol.h, { request_id: start.move.request_id })).ok).toBe(true);
    await vi.waitFor(async () => { expect((await getMoveIn(w.n, carol.id))?.error).toMatch(/MOVE_PAGES/); });
    expect(asked).toBeLessThan(10);
    expect(await w.h.getMemory(carol.h, 'notes.one')).not.toBeNull();
    // An honest answer at the next round of the old home, and the move is done.
    delete w.between['move-records'];
    await moveRound(w.depsH());
    await w.arrives(carol, 'done');
    expect(await w.n.getMemory(carol.n, 'notes.one')).not.toBeNull();
  });

  it('end when they bring far more than an account holds', async () => {
    const erin = await w.person('erin');
    let sent = 0;
    const big = 'x'.repeat(1_000_000);
    w.between['move-records'] = async () => {
      sent++;
      return { ok: true, data: { records: [{ owner: 'nobody@nowhere', key: `k${sent}`, value: big }], next: { source: 0, after: `k${String(sent).padStart(9, '0')}` } } };
    };
    const start = await startMoveIn(w.depsN(), erin.n);
    if (!start.ok) throw new Error(start.code);
    await confirmMoveOut(w.depsH(), erin.h, { request_id: start.move.request_id });
    await vi.waitFor(async () => { expect((await getMoveIn(w.n, erin.id))?.error).toMatch(/MOVE_TOO_LARGE/); }, { timeout: 60_000 });
    expect(sent).toBeLessThan(1000);
  }, 90_000);

  it('a large honest account moves whole: hundreds of records over many pages, with a shared place between them', async () => {
    const dave = await w.person('dave');
    for (let i = 0; i < 450; i++) await w.put(w.h, dave.h, `notes.n${String(i).padStart(4, '0')}`, { i });
    for (let i = 0; i < 450; i++) await w.put(w.h, dave.h, `organism.org-9.w.ws-9.shared.notes.${String(i).padStart(4, '0')}.published`, { i });
    await w.move(dave);
    expect((await records(dave.n)).filter(r => r.key.startsWith('notes.')).length).toBe(450);
    expect((await records(dave.n)).filter(r => r.key.startsWith('organism.')).length).toBe(0);
    expect((await getMoveIn(w.n, dave.id))?.counts).toMatchObject({ refused: 0 });
  }, 60_000);
});

describe('a file of a move', () => {
  it('larger than this node takes is not kept slice by slice; a file that fits arrives', async () => {
    const frank = await w.person('frank');
    await w.file(w.h, frank.h, 'docs/fits.txt', Buffer.alloc(700_000, 7));
    let slices = 0;
    let held = 0;
    w.between['move-files'] = async (body, handler) => {
      const page = await handler(body);
      if (slices < 40) {
        // A file of 90 MB, announced as such, whose slices go on.
        const data = Buffer.alloc(500_000, 1).toString('base64');
        const at = slices * 500_000;
        slices++;
        held = Math.max(held, process.memoryUsage().external);
        return { ok: true, data: { files: [{ owner: frank.h, key: 'docs/huge.bin', size: 90_000_000, mime_type: 'text/plain', visibility: 'private', tags: [], created_at: new Date().toISOString(), start: at, data }], next: slices < 40 ? { source: 0, after: null, key: 'docs/huge.bin', offset: at + 500_000 } : { source: 0, after: 'docs/a', key: null, offset: 0 } } };
      }
      return page;
    };
    const concat = vi.spyOn(Buffer, 'from');
    await w.move(frank);
    // No slice of the refused file was decoded, so none was held in memory.
    const decoded = (concat.mock.calls as unknown[][]).filter(c => c[1] === 'base64' && String(c[0]).length > 100_000).length;
    concat.mockRestore();
    expect(decoded).toBeLessThan(5);
    expect(await w.n.getStorageFileMeta(frank.n, 'docs/huge.bin')).toBeNull();
    expect((await w.n.getStorageFileMeta(frank.n, 'docs/fits.txt'))?.size).toBe(700_000);
    const back = (await getMoveOut(w.h, frank.h))?.kept_back ?? [];
    expect(back.filter(k => k.key === 'docs/huge.bin')).toEqual([{ owner: frank.h, key: 'docs/huge.bin', kind: 'file' }]);
  });
});

describe('what a confirmed move makes at the new home', () => {
  it('the agents the log names with their permissions, the two kinds of consent, and a notice of both', async () => {
    const gina = await w.person('gina');
    await w.agent(w.h, 'gina', w.H, 'helper', ['memory:read', 'memory:write']);
    const consent = (pattern: string, recipient: string) => w.h.createConsent({
      id: `c-${pattern}-${recipient}`, ownerGaii: gina.h, dataPattern: pattern, recipient, purpose: 'federation_login', scope: 'auth', expires: null,
      status: 'active', grantedAt: new Date().toISOString(), revokedAt: null,
    } as never);
    await consent('_identity', 'node:aimeat-third');
    await consent('_act', 'node:aimeat-third');
    w.between['move-confirmed'] = async (body, handler) => handler({
      ...body,
      agents: [...(body.agents as unknown[]), { name: 'stranger', public_key: 'pk-stranger', scopes: ['*'] }],
      consents: [...(body.consents as unknown[]),
        { recipient: 'node:aimeat-fourth', scope: 'read', data_pattern: 'notes.*', purpose: 'x', expires: null },
        { recipient: 'node:aimeat-fourth', scope: 'read', data_pattern: '_identity', purpose: 'x', expires: null },
        { recipient: 'node:aimeat-fifth', scope: 'auth', data_pattern: '*', purpose: 'x', expires: null }],
    });
    await w.move(gina);
    const agents = await w.n.getAgentsByOwner(gina.nName);
    expect(agents.map(a => a.name)).toEqual(['helper']);
    expect(agents[0]).toMatchObject({ publicKey: 'pk-helper', defaultScopes: ['memory:read', 'memory:write'] });
    const held = (await w.n.listConsents(gina.n, { status: 'active' })).map(c => `${c.recipient} ${c.dataPattern} ${c.scope}`).sort();
    expect(held).toEqual([
      `node:${w.H} _act auth`, `node:${w.H} _identity auth`, 'node:aimeat-third _act auth', 'node:aimeat-third _identity auth',
    ]);
    const notice = (await w.n.listMemory(gina.n, { prefix: 'notif.' })).map(r => r.value as { type: string; body: string }).find(v => v.type === 'home_moved_here');
    expect(notice?.body).toContain('helper');
    expect(notice?.body).toContain('aimeat-third');
    expect(notice?.body).not.toContain('stranger');
  });

  it('two deliveries at the same moment add the morsels once, and make one copy', async () => {
    const hank = await w.person('hank');
    await w.h.updateGHII(hank.h, { morselBalance: 120 });
    await w.n.updateGHII(hank.n, { morselBalance: 7 });
    await w.put(w.h, hank.h, 'notes.a', { t: 1 });
    let body: Record<string, unknown> | null = null;
    w.between['move-confirmed'] = async (b) => { body = b; return { ok: false, status: 502, code: 'NODE_UNREACHABLE', message: 'later' }; };
    const start = await startMoveIn(w.depsN(), hank.n);
    if (!start.ok) throw new Error(start.code);
    await confirmMoveOut(w.depsH(), hank.h, { request_id: start.move.request_id });
    let pages = 0;
    w.between['move-records'] = async (b, handler) => { if (!b.after && !b.source) pages++; return handler(b); };
    const msg = () => ({ node: w.H, kind: 'move-confirmed' as const, body: JSON.parse(JSON.stringify({ ...body!, kind: 'move-confirmed' })) as Record<string, unknown> });
    const both = await Promise.all([receiveMoveConfirmed(w.depsN(), msg()), receiveMoveConfirmed(w.depsN(), msg())]);
    expect(both.map(o => o.ok)).toEqual([true, true]);
    await w.arrives(hank, 'done');
    expect((await w.n.getGHII(hank.n))?.morselBalance).toBe(127);
    expect(pages).toBe(1);
  });

  it('a number of morsels no account holds is cut to what another server may add', async () => {
    const ivy = await w.person('ivy');
    w.between['move-confirmed'] = async (b, handler) => handler({ ...b, morsels: 9_000_000_000 });
    await w.move(ivy);
    expect((await w.n.getGHII(ivy.n))?.morselBalance).toBe(w.depsN().config.maxOperatorMintPerDay);
  });
});

describe('a copy that stopped', () => {
  it('by a restart starts again, and what arrived before counts as arrived', async () => {
    const jane = await w.person('jane');
    await w.put(w.h, jane.h, 'notes.a', { b: 2, a: 1 });
    // The process ends while the first page is on its way: nobody writes an error.
    let hang = true;
    let asked = 0;
    w.between['move-records'] = async (b, handler) => { asked++; return hang ? new Promise(() => undefined) : handler(b); };
    const start = await startMoveIn(w.depsN(), jane.n);
    if (!start.ok) throw new Error(start.code);
    await confirmMoveOut(w.depsH(), jane.h, { request_id: start.move.request_id });
    await vi.waitFor(() => { expect(asked).toBe(1); });
    expect((await getMoveIn(w.n, jane.id))?.state).toBe('moving');
    await w.put(w.n, jane.n, 'notes.a', { a: 1, b: 2 });   // the record the first copy had written
    hang = false;
    // Soon after, the copy may still run: no second one starts.
    await moveRound(w.depsH());
    await new Promise(r => setTimeout(r, 50));
    expect((await getMoveIn(w.n, jane.id))?.state).toBe('moving');
    await putMoveIn(w.n, jane.id, cur => ({ ...cur!, copy_at: new Date(Date.now() - 3_600_000).toISOString() } as never));
    await moveRound(w.depsH());
    await w.arrives(jane, 'done');
    expect((await getMoveIn(w.n, jane.id))?.counts).toMatchObject({ records: expect.any(Number) as number, refused: 0 });
    expect((await getMoveOut(w.h, jane.h))?.kept_back?.map(k => k.key) ?? []).not.toContain('notes.a');
  });

  it('after the old home took the word that all arrived, asks nothing more of the pages', async () => {
    const kate = await w.person('kate');
    await w.put(w.h, kate.h, 'notes.a', { t: 1 });
    // The old home hears "done", and its answer is lost.
    let lost = true;
    w.between['move-done'] = async (b, handler) => { const out = await handler(b); if (lost) { lost = false; return { ok: false, status: 502, code: 'NODE_UNREACHABLE', message: 'lost' }; } return out; };
    const start = await startMoveIn(w.depsN(), kate.n);
    if (!start.ok) throw new Error(start.code);
    await confirmMoveOut(w.depsH(), kate.h, { request_id: start.move.request_id });
    await vi.waitFor(async () => { expect((await getMoveIn(w.n, kate.id))?.error).toBeTruthy(); });
    expect((await getMoveOut(w.h, kate.h))?.state).toBe('done');
    await moveRound(w.depsN());
    await w.arrives(kate, 'done');
    expect((await getMoveIn(w.n, kate.id))?.error).toBeUndefined();
  });
});
