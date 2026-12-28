/**
 * @file test/unit/team-work-after-the-sending.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What becomes of work one team sent to another (services/team/handovers.ts, handover-view.ts):
 *   who in the sending team hears of it when whoever sent it has left, which title the sending team reads
 *   when its own item is gone, and an edit of an item at the same moment as it is marked done, sent or
 *   taken back.
 * @usage cd aimeat && pnpm exec vitest run test/unit/team-work-after-the-sending.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { leaveOrganism } from '../../src/services/organism/lifecycle.js';
import { revokeWorkspaceRole } from '../../src/services/place/roles.js';
import { teamSetupForCaller, teamWaitingForCaller } from '../../src/services/team/for-caller.js';
import { grantsOf } from '../../src/services/team/internal/setup.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { readTeamRecord } from '../../src/services/team-record/record.js';
import { finishWork, returnWork, sendWork, setIntake, takeWork, takenItemId, withdrawWork } from '../../src/services/team/handovers.js';
import { handoverWaiting, readHandover, readHandovers } from '../../src/services/team/handover-view.js';

let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };
let sales = '', delivery = '';
let terms: { id: string; text: string }[] = [];
const ghii = (n: string) => `${n}@${config.nodeId}`;
const as = (name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, config.nodeId, storage);

async function account(name: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
  await storage.createGHII({ username: name, nodeId: config.nodeId, ghii: ghii(name), displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, locale: 'en', createdAt: now, updatedAt: now });
}
async function makeTeam(lead: string, name: string): Promise<string> {
  const made = await teamSetupForCaller(deps, as(lead), { dry_run: false, teams: [{ name, language: 'en' }] });
  if (!made.ok) throw new Error(made.message);
  return made.teams[0].organism_id!;
}
async function join(org: string, inviter: string, name: string): Promise<void> {
  const [organism, record] = [(await storage.getOrganism(org))!, (await readTeamRecord(storage, org))!];
  await addOrganismMember(storage, config, { organism, inviterGhii: inviter, inviteeRaw: name, role: 'member', workspaces: grantsOf(record) });
}
const send = (who: string, extra: Record<string, unknown> = {}) => sendWork(deps, as(who), sales, {
  to: delivery, title: 'Harbour delivery', text: 'Agreed on two phases.', checks: terms.map(t => ({ term: t.id, state: 'met', basis: 'The signed offer' })), ...extra,
});
const heard = async (name: string) => (await storage.listMemory(ghii(name), { prefix: 'notif.' }))
  .map(r => r.value as { type?: string; title?: string; body?: string }).filter(v => String(v.type).startsWith('team_work_') && v.type !== 'team_work_sent');
const kinds = async (name: string) => (await heard(name)).map(n => n.type).sort();
const itemKey = async (org: string, id: string) => `organism.${org}.w.${(await readTeamRecord(storage, org))!.workspaces.shared}.shared.items.${id}`;
const rows = async (org: string, id: string) => (await storage.listAllMemory({ prefix: await itemKey(org, id) })).items;
const edit = async (org: string, id: string, change: Record<string, unknown>) => {
  const found = await rows(org, id);
  expect(found.length).toBeGreaterThan(0);
  for (const r of found) await storage.setMemory({ ...r, value: { ...(r.value as object), ...change }, version: r.version + 1, updatedAt: new Date().toISOString() });
};
const drop = async (org: string, id: string) => { for (const r of await rows(org, id)) await storage.deleteMemory(r.ownerGaii, r.key); };
const leaves = async (name: string) => { expect(await leaveOrganism(deps, (await storage.getOrganism(sales))!, name)).toEqual({ ok: true }); };

// alice leads sales, carol is its member; bob leads delivery.
beforeEach(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  for (const n of ['alice', 'bob', 'carol']) await account(n);
  sales = await makeTeam('alice', 'Sales');
  delivery = await makeTeam('bob', 'Delivery');
  await join(sales, 'alice', 'carol');
  terms = (await setIntake(deps, as('bob'), delivery, { on: true, takes: 'Sold projects', terms: ['The scope is written'] })).intake!.terms;
});

describe('who in the sending team hears what became of the work', () => {
  it('the leads, when whoever sent it is not in the team any more', async () => {
    const [a, b] = [await send('carol'), await send('carol', { title: 'Pier survey' })];
    await leaves('carol');
    await takeWork(deps, as('bob'), delivery, a.id, {});
    await finishWork(deps, as('bob'), delivery, a.id, { answer: 'Delivered on Friday' });
    await returnWork(deps, as('bob'), delivery, b.id, { reason: 'Who do we call?' });
    expect(await heard('carol')).toEqual([]);
    const told = await heard('alice');
    expect(told.map(n => n.type).sort()).toEqual(['team_work_done', 'team_work_returned', 'team_work_taken']);
    expect(JSON.stringify(told)).toMatch(/Delivered on Friday/);
    expect(JSON.stringify(told)).toMatch(/Pier survey/);
  });

  it('and returned work of somebody who left waits for the leads', async () => {
    const { id } = await send('carol');
    await returnWork(deps, as('bob'), delivery, id, { reason: 'Who do we call?' });
    expect(await handoverWaiting(deps, as('alice'))).toEqual([]);
    expect((await readHandovers(deps, as('alice'), sales)).outgoing[0]).not.toHaveProperty('waits_for_you');
    await leaves('carol');
    expect(await handoverWaiting(deps, as('alice'))).toMatchObject([{ organism_id: sales, needs: 'fix', count: 1, first: 'Harbour delivery' }]);
    expect((await readHandovers(deps, as('alice'), sales)).outgoing).toMatchObject([{ id, waits_for_you: true }]);
    const asked = await teamWaitingForCaller(deps, as('alice'));
    expect(asked.ok && asked.to_decide).toMatchObject([{ organism_id: sales, kind: 'handover', needs: 'fix' }]);
    // The lead corrects it and sends it again, and it waits for them from then on.
    expect(await send('alice', { id, text: 'Call Maria.' })).toMatchObject({ id, rev: 2 });
    expect(await handoverWaiting(deps, as('alice'))).toEqual([]);
  });

  it('a sender who may not read the team\'s shared knowledge any more hears that something happened, and none of the words', async () => {
    const { id } = await send('carol');
    const shared = (await readTeamRecord(storage, sales))!.workspaces.shared;
    expect(await revokeWorkspaceRole(storage, config, { creatorGhii: ghii('alice'), orgId: sales, ws: shared, grantee: 'carol' })).toBeGreaterThan(0);
    await returnWork(deps, as('bob'), delivery, id, { reason: 'Who do we call?' });
    const told = await heard('carol');
    expect(told.map(n => n.type)).toEqual(['team_work_returned']);
    expect(JSON.stringify(told)).not.toMatch(/Harbour|Who do we call/);
  });

  it('usage: a sender who is in the team hears all three, with the title, the reason and the answer; the lead hears nothing more', async () => {
    const { id } = await send('carol');
    await returnWork(deps, as('bob'), delivery, id, { reason: 'Who do we call?' });
    await send('carol', { id, text: 'Call Maria.' });
    await takeWork(deps, as('bob'), delivery, id, {});
    await finishWork(deps, as('bob'), delivery, id, { answer: 'Delivered on Friday' });
    expect(await kinds('carol')).toEqual(['team_work_done', 'team_work_returned', 'team_work_taken']);
    const told = JSON.stringify(await heard('carol'));
    for (const words of ['Who do we call?', 'Delivered on Friday', 'Harbour delivery']) expect(told).toContain(words);
    expect(await heard('alice')).toEqual([]);
  });
});

describe('the title the sending team reads', () => {
  it('is the one it sent, never the receiving team\'s own, when its item is gone', async () => {
    const { id } = await send('alice');
    await takeWork(deps, as('bob'), delivery, id, {});
    await edit(delivery, takenItemId(id), { title: 'Margin problem at the harbour' });
    await drop(sales, `sent-${id}`);
    await finishWork(deps, as('bob'), delivery, id, { answer: 'Delivered on Friday' });
    const [row] = (await readHandovers(deps, as('alice'), sales)).outgoing;
    const whole = await readHandover(deps, as('alice'), sales, id);
    for (const got of [row, whole]) expect(got).toMatchObject({ title: 'Harbour delivery', state: 'done', who: 'bob', answer: 'Delivered on Friday' });
    expect(JSON.stringify([row, whole, await heard('alice')])).not.toContain('Margin');
    // The receiving team reads its own.
    expect((await readHandovers(deps, as('bob'), delivery)).incoming).toMatchObject([{ title: 'Margin problem at the harbour' }]);
  });

  it('a work taken before the title was kept with it has none then, and the state stays', async () => {
    const { id } = await send('alice');
    await takeWork(deps, as('bob'), delivery, id, {});
    const [taken] = await rows(delivery, takenItemId(id));
    const { title: _title, ...from } = (taken.value as { from: Record<string, unknown> }).from;
    void _title;
    await edit(delivery, takenItemId(id), { from, title: 'Margin problem' });
    await drop(sales, `sent-${id}`);
    expect(await readHandover(deps, as('alice'), sales, id)).toMatchObject({ title: null, state: 'taken', who: 'bob' });
  });

  it('usage: the sender\'s own item gives its title while it is there', async () => {
    const { id } = await send('alice');
    await takeWork(deps, as('bob'), delivery, id, {});
    await edit(sales, `sent-${id}`, { title: 'Harbour delivery, phase 1' });
    expect((await readHandovers(deps, as('alice'), sales)).outgoing).toMatchObject([{ title: 'Harbour delivery, phase 1' }]);
  });
});

describe('an edit of the item at the same moment', () => {
  /** The storage, with one edit of `key` made right after its first read by the act under test. */
  const racing = (key: string, change: Record<string, unknown>) => {
    let done = false;
    return new Proxy(storage, {
      get(target, prop, receiver) {
        const real = Reflect.get(target, prop, receiver) as unknown;
        if (typeof real !== 'function') return real;
        if (prop !== 'listAllMemory') return (real as (...a: unknown[]) => unknown).bind(target);
        return async (opts: { prefix?: string }) => {
          const out = await target.listAllMemory(opts as never);
          const hit = out.items.find((r: MemoryRecord) => r.key === `${key}.draft`);
          // The read of the item itself, by its id and not by the draft's own key.
          if (!done && hit && opts.prefix === key) {
            done = true;
            await target.setMemory({ ...hit, value: { ...(hit.value as object), ...change }, version: hit.version + 1, updatedAt: new Date(Date.now() + 5).toISOString() });
          }
          return out;
        };
      },
    });
  };
  const valueOf = async (org: string, id: string) => (await rows(org, id))[0].value as Record<string, unknown>;

  it('stays when the work is marked done', async () => {
    const { id } = await send('alice');
    await takeWork(deps, as('bob'), delivery, id, {});
    const own = takenItemId(id);
    await finishWork({ storage: racing(await itemKey(delivery, own), { notes: 'The crane comes on Monday' }), config }, as('bob'), delivery, id, { answer: 'Delivered' });
    expect(await valueOf(delivery, own)).toMatchObject({ notes: 'The crane comes on Monday', status: 'done', answer: 'Delivered' });
    expect(await readHandover(deps, as('alice'), sales, id)).toMatchObject({ state: 'done', answer: 'Delivered' });
  });

  it('is not written over by sending it again or taking it back: the caller reads it again', async () => {
    const { id } = await send('alice');
    const own = `sent-${id}`, key = await itemKey(sales, own);
    await expect(sendWork({ storage: racing(key, { notes: 'Three phases' }), config }, as('alice'), sales, { id, text: 'Two', checks: terms.map(t => ({ term: t.id, state: 'met', basis: 'x' })) }))
      .rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    expect(await valueOf(sales, own)).toMatchObject({ notes: 'Three phases' });
    await expect(withdrawWork({ storage: racing(key, { notes: 'Four phases' }), config }, as('alice'), sales, id)).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    expect(await valueOf(sales, own)).toMatchObject({ notes: 'Four phases', to: { handover: id } });
    expect((await readHandovers(deps, as('bob'), delivery)).incoming).toMatchObject([{ id, state: 'sent' }]);
    expect(await withdrawWork(deps, as('alice'), sales, id)).toMatchObject({ withdrawn: true });
  });
});
