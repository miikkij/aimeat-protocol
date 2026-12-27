/**
 * @file test/unit/team-work-between-teams.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two rules of the work one team sends to another (services/team/handover-view.ts, handovers.ts).
 *   The sending team never reads what the receiving team wrote into its own item, also when the sender's
 *   own item is gone. The receivers get a notice for work that is new or changed, and at most a set number
 *   of them from one sender in an hour; the work itself goes every time.
 * @usage cd aimeat && pnpm exec vitest run test/unit/team-work-between-teams.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — Work is compared with what the receivers were last told about.
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { teamSetupForCaller } from '../../src/services/team/for-caller.js';
import { readTeamRecord } from '../../src/services/team-record/record.js';
import { finishWork, returnWork, sendWork, setIntake, takeWork, takenItemId, WORK_NOTICE_LIMIT, withdrawWork } from '../../src/services/team/handovers.js';
import { readHandover, readHandovers } from '../../src/services/team/handover-view.js';

let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };
let sales = '', delivery = '';
let terms: { id: string; text: string }[] = [];
let round = 0;
let alice = '', bob = '';
const as = (name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, config.nodeId, storage);

async function account(name: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
  await storage.createGHII({ username: name, nodeId: config.nodeId, ghii: `${name}@${config.nodeId}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, locale: 'en', createdAt: now, updatedAt: now });
}
async function makeTeam(lead: string, name: string): Promise<string> {
  const made = await teamSetupForCaller(deps, as(lead), { dry_run: false, teams: [{ name, language: 'en' }] });
  if (!made.ok) throw new Error(made.message);
  return made.teams[0].organism_id!;
}
const checks = (basis = 'The signed offer') => terms.map(t => ({ term: t.id, state: 'met', basis }));
const send = (extra: Record<string, unknown> = {}) => sendWork(deps, as(alice), sales, { to: delivery, title: 'Harbour delivery', text: 'Agreed on two phases.', checks: checks(), ...extra });
const notices = async () => (await storage.listMemory(`${bob}@${config.nodeId}`, { prefix: 'notif.' }))
  .filter(r => (r.value as { type?: string }).type === 'team_work_sent').length;

beforeEach(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  // The hourly count is the process's, by account name, so each test has its own names.
  round++;
  [alice, bob] = [`alice${round}`, `bob${round}`];
  for (const n of [alice, bob]) await account(n);
  sales = await makeTeam(alice, 'Sales');
  delivery = await makeTeam(bob, 'Delivery');
  terms = (await setIntake(deps, as(bob), delivery, { on: true, takes: 'Sold projects', terms: ['The scope is written'] })).intake!.terms;
});

describe('what the sending team reads', () => {
  it('never the receiving team\'s own words, also when its own item is gone', async () => {
    const { id } = await send();
    await returnWork(deps, as(bob), delivery, id, { reason: 'Who do we call?' });
    await send({ id, text: 'Call Maria.' });
    await takeWork(deps, as(bob), delivery, id, {});
    const key = `organism.${delivery}.w.${(await readTeamRecord(storage, delivery))!.workspaces.shared}.shared.items.${takenItemId(id)}`;
    const { items } = await storage.listAllMemory({ prefix: key });
    for (const r of items) {
      await storage.setMemory({ ...r, value: { ...(r.value as object), notes: 'Our margin is thin here', refs: ['internal-price-list'], checks: [{ term: 'Own check', state: 'met', basis: 'Only for us' }] } });
    }
    expect(items.length).toBeGreaterThan(0);
    const before = await readHandover(deps, as(alice), sales, id);
    expect(before).toMatchObject({ direction: 'out', text: 'Call Maria.', checks: [{ term: 'The scope is written' }], returns: [{ reason: 'Who do we call?' }] });

    const own = (await storage.listAllMemory({ prefix: `organism.${sales}.w.${(await readTeamRecord(storage, sales))!.workspaces.shared}.shared.items.` })).items;
    for (const r of own) await storage.deleteMemory(r.ownerGaii, r.key);
    const after = await readHandover(deps, as(alice), sales, id);
    expect(JSON.stringify(after)).not.toMatch(/margin|price-list|Only for us/);
    // What the list says of it stays: the title, the state, who has it and the reason it once came back.
    expect(after).toMatchObject({ id, state: 'taken', title: 'Harbour delivery', who: bob, text: '', refs: [], checks: [], returns: [{ reason: 'Who do we call?' }] });
  });

  it('usage: the receiving team reads its own item when the sender\'s is gone, and the sender gets the answer', async () => {
    const { id } = await send();
    await takeWork(deps, as(bob), delivery, id, {});
    await finishWork(deps, as(bob), delivery, id, { answer: 'Delivered on Friday' });
    const own = (await storage.listAllMemory({ prefix: `organism.${sales}.w.${(await readTeamRecord(storage, sales))!.workspaces.shared}.shared.items.` })).items;
    for (const r of own) await storage.deleteMemory(r.ownerGaii, r.key);
    expect(await readHandover(deps, as(bob), delivery, id)).toMatchObject({ direction: 'in', text: 'Agreed on two phases.', checks: [{ term: 'The scope is written' }] });
    expect(await readHandover(deps, as(alice), sales, id)).toMatchObject({ state: 'done', answer: 'Delivered on Friday' });
  });
});

describe('the notices of sent work', () => {
  it('the same work sent again gives no second notice; a change and a corrected return do', async () => {
    const { id } = await send();
    expect(await notices()).toBe(1);
    expect(await send({ id })).toMatchObject({ id, rev: 2 });
    expect(await notices(), 'nothing changed').toBe(1);
    await send({ id, text: 'Agreed on three phases.' });
    expect(await notices(), 'the text changed').toBe(2);
    await send({ id, text: 'Agreed on three phases.', checks: checks('The new offer') });
    expect(await notices(), 'an answer changed').toBe(3);
    await returnWork(deps, as(bob), delivery, id, { reason: 'Which harbour?' });
    await send({ id, text: 'Agreed on three phases.', checks: checks('The new offer') });
    expect(await notices(), 'back after a return').toBe(4);
  });

  it('a text changed in the matter itself gives a notice at the next sending', async () => {
    const { id } = await send();
    const own = (await storage.listAllMemory({ prefix: `organism.${sales}.w.${(await readTeamRecord(storage, sales))!.workspaces.shared}.shared.items.` })).items;
    expect(own.length).toBeGreaterThan(0);
    for (const r of own) await storage.setMemory({ ...r, value: { ...(r.value as object), notes: 'Agreed on three phases.' }, version: r.version + 1 });
    expect(await send({ id, title: undefined, text: undefined })).toMatchObject({ rev: 2 });
    expect(await notices()).toBe(2);
    await send({ id, title: undefined, text: undefined });
    expect(await notices(), 'they were told of this text').toBe(2);
  });

  it('work the hourly limit gave no notice of gives one when it is sent again after the hour, also after a return', async () => {
    const { id: back } = await send({ title: 'Sent back once' });
    await returnWork(deps, as(bob), delivery, back, { reason: 'Which harbour?' });
    for (let i = 1; i < WORK_NOTICE_LIMIT.max; i++) {
      const { id } = await send({ title: `Harbour ${i}` });
      await withdrawWork(deps, as(alice), sales, id);
    }
    const { id: late } = await send({ title: 'The last one' });
    await send({ id: back, title: 'Sent back once' });
    expect(await notices()).toBe(WORK_NOTICE_LIMIT.max);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 3_600_000 });
    try {
      for (const [id, title] of [[late, 'The last one'], [back, 'Sent back once']]) { await send({ id, title }); await send({ id, title }); }
    } finally { vi.useRealTimers(); }
    expect(await notices(), 'one for each').toBe(WORK_NOTICE_LIMIT.max + 2);
  }, 60_000);

  it('one sender causes a set number of notices to one team in an hour, and the work still goes', async () => {
    for (let i = 0; i < WORK_NOTICE_LIMIT.max + 5; i++) {
      const { id } = await send({ title: `Harbour ${i}` });
      if (i < WORK_NOTICE_LIMIT.max + 4) await withdrawWork(deps, as(alice), sales, id);
    }
    expect(await notices()).toBe(WORK_NOTICE_LIMIT.max);
    expect((await readHandovers(deps, as(bob), delivery)).incoming).toMatchObject([{ state: 'sent', title: `Harbour ${WORK_NOTICE_LIMIT.max + 4}` }]);
  }, 60_000);
});
