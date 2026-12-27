/**
 * @file test/unit/team-unit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A team and the unit it belongs to (services/team/unit-links.ts, unit-view.ts, unit-acts.ts),
 *   on an in-memory node with teams made by the real setup: who can make and end the link, what each side
 *   sees and what it does not, a blocker taken and answered, a decision adopted or refused, what waits for
 *   a lead, what a deleted team leaves, and the fields a team made earlier gets.
 * @usage pnpm exec vitest run test/unit/team-unit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { teamSetupForCaller, teamStatusForCaller } from '../../src/services/team/for-caller.js';
import { proposeToTeam } from '../../src/services/team/proposals.js';
import { readTeamRecord, updateTeamRecord } from '../../src/services/team-record/record.js';
import { grantsOf } from '../../src/services/team/internal/setup.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { deleteOrganismRecords } from '../../src/services/organism/lifecycle.js';
import { answerTeam, askUnit, leaveUnit, organismIdFrom, setUnitShares } from '../../src/services/team/unit-links.js';
import { answerDecision, markForTeams, takeBlocker } from '../../src/services/team/unit-acts.js';
import { readUnitView } from '../../src/services/team/unit-view.js';
import { unitWaiting } from '../../src/services/team/unit-waiting.js';
import { addTeamKitFieldsAtStart } from '../../src/services/team/kit-fields.js';

let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };
let project = '';
let unit = '';
const as = (name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, config.nodeId, storage);

async function account(name: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
  await storage.createGHII({ username: name, nodeId: config.nodeId, ghii: `${name}@${config.nodeId}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, locale: 'en', createdAt: now, updatedAt: now });
}
async function join(org: string, inviter: string, name: string): Promise<void> {
  const [organism, record] = [(await storage.getOrganism(org))!, (await readTeamRecord(storage, org))!];
  await addOrganismMember(storage, config, { organism, inviterGhii: inviter, inviteeRaw: name, role: 'member', workspaces: grantsOf(record) });
}
async function makeTeam(lead: string, name: string): Promise<string> {
  const made = await teamSetupForCaller(deps, as(lead), { dry_run: false, teams: [{ name, language: 'en' }] });
  if (!made.ok) throw new Error(made.message);
  return made.teams[0].organism_id!;
}
/** Write matters into a team as one of its members; answers the record ids. */
async function write(org: string, who: string, items: Record<string, unknown>[]): Promise<string[]> {
  const r = await proposeToTeam(deps, as(who), org, items, true);
  expect(r.left_out).toEqual([]);
  return r.written.map(w => w.record);
}
const link = async () => {
  await askUnit(deps, as('alice'), project, { to: unit });
  await answerTeam(deps, as('bob'), unit, project, { accept: true });
};
const notes = async (name: string) => (await storage.listAllMemory({ prefix: 'notif.', limit: 200 })).items
  .filter(r => r.ownerGaii.startsWith(`${name}@`)).map(r => (r.value as { type?: string }).type).filter(t => String(t).startsWith('team_'));
const refused = (code: string) => expect.objectContaining({ code });

// alice leads the project, carol is its member; bob leads the unit, dave is its member.
beforeEach(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  for (const n of ['alice', 'bob', 'carol', 'dave', 'erin']) await account(n);
  project = await makeTeam('alice', 'Harbour project');
  unit = await makeTeam('bob', 'Software unit');
  await join(project, 'alice', 'carol');
  await join(unit, 'bob', 'dave');
});

describe('the link needs both leads', () => {
  it('a team asks, the unit sees nothing but the ask, and a yes makes the link', async () => {
    await write(project, 'alice', [{ kind: 'blocker', title: 'The test bench is broken' }]);
    expect(await askUnit(deps, as('alice'), project, { to: `https://node.example/v1/profile?tab=organisms&org=${unit}#x` })).toMatchObject({ state: 'asked' });
    expect(await notes('bob')).toEqual(['team_unit_ask']);
    const asked = await readUnitView(deps, as('bob'), unit);
    expect(asked.teams).toMatchObject([{ organism_id: project, state: 'asked', blockers: [], decisions: [] }]);
    // The unit's name is not told to a team its lead has not accepted.
    expect((await readUnitView(deps, as('alice'), project)).unit).toMatchObject({ state: 'asked', name: null });
    expect(await answerTeam(deps, as('bob'), unit, project, { accept: true })).toMatchObject({ state: 'active' });
    expect(await notes('alice')).toEqual(['team_unit_accepted']);
    expect((await readUnitView(deps, as('carol'), project)).unit).toMatchObject({ state: 'active', name: 'Software unit' });
    expect((await readUnitView(deps, as('bob'), unit)).teams![0].blockers.map(b => b.title)).toEqual(['The test bench is broken']);
  });

  it('a member of either side, an outsider and a team that did not ask get no link', async () => {
    await expect(askUnit(deps, as('carol'), project, { to: unit })).rejects.toEqual(refused('LEADS_ONLY'));
    await expect(askUnit(deps, as('erin'), project, { to: unit })).rejects.toEqual(refused('NOT_FOUND'));
    await expect(answerTeam(deps, as('bob'), unit, project, { accept: true })).rejects.toEqual(refused('NOT_FOUND'));
    await askUnit(deps, as('alice'), project, { to: unit });
    await expect(answerTeam(deps, as('dave'), unit, project, { accept: true })).rejects.toEqual(refused('LEADS_ONLY'));
    await expect(answerTeam(deps, as('alice'), unit, project, { accept: true })).rejects.toEqual(refused('NOT_FOUND'));
    expect((await readUnitView(deps, as('dave'), unit)).teams).toBeUndefined();
  });

  it('one record alone is no link, whichever side wrote it', async () => {
    await updateTeamRecord(storage, config, unit, u => { u.parts = [{ organism_id: project, state: 'active', by: 'bob', at: new Date().toISOString() }]; });
    await write(project, 'alice', [{ kind: 'blocker', title: 'The test bench is broken' }]);
    expect((await readUnitView(deps, as('bob'), unit)).teams).toEqual([]);
    await updateTeamRecord(storage, config, unit, u => { u.parts = []; });
    await updateTeamRecord(storage, config, project, p => { p.partOf = { organism_id: unit, blockers: true, decisions: true, by: 'alice', at: new Date().toISOString() }; });
    expect((await readUnitView(deps, as('alice'), project)).unit).toBeNull();
    // The old entry does not count when the team asks for the first time.
    await updateTeamRecord(storage, config, unit, u => { u.parts = [{ organism_id: project, state: 'active', by: 'bob', at: new Date().toISOString() }]; });
    await updateTeamRecord(storage, config, project, p => { delete p.partOf; });
    expect(await askUnit(deps, as('alice'), project, { to: unit })).toMatchObject({ state: 'asked' });
  });

  it('a no holds for seven days, also over leaving, and says why', async () => {
    await askUnit(deps, as('alice'), project, { to: unit });
    await expect(answerTeam(deps, as('bob'), unit, project, { accept: false })).rejects.toEqual(refused('INVALID_INPUT'));
    await answerTeam(deps, as('bob'), unit, project, { accept: false, reason: 'It is a customer project of another unit' });
    expect((await readUnitView(deps, as('alice'), project)).unit).toMatchObject({ state: 'declined', reason: 'It is a customer project of another unit' });
    await expect(askUnit(deps, as('alice'), project, { to: unit })).rejects.toEqual(refused('DECLINED'));
    await leaveUnit(deps, as('alice'), project);
    await expect(askUnit(deps, as('alice'), project, { to: unit })).rejects.toEqual(refused('DECLINED'));
    // The unit's lead can still change their mind only when the team asks again.
    await expect(answerTeam(deps, as('bob'), unit, project, { accept: true })).rejects.toEqual(refused('NOT_FOUND'));
  });

  it('a circle is refused, directly and through another unit', async () => {
    await link();
    const top = await makeTeam('alice', 'Whole company');
    await expect(askUnit(deps, as('bob'), unit, { to: project })).rejects.toEqual(refused('CIRCLE'));
    await askUnit(deps, as('bob'), unit, { to: top });
    await answerTeam(deps, as('alice'), top, unit, { accept: true });
    await expect(askUnit(deps, as('alice'), top, { to: project })).rejects.toEqual(refused('CIRCLE'));
    await expect(askUnit(deps, as('alice'), project, { to: top })).rejects.toEqual(refused('ALREADY_IN_UNIT'));
    await expect(askUnit(deps, as('alice'), project, { to: project })).rejects.toEqual(refused('INVALID_INPUT'));
    await expect(askUnit(deps, as('alice'), project, { to: 'no-such-team' })).rejects.toEqual(refused('NOT_FOUND'));
  });

  it('one person who leads both makes it at once, and the address of a page is read', async () => {
    const own = await makeTeam('alice', 'Small team');
    expect(await askUnit(deps, as('alice'), own, { to: project })).toMatchObject({ state: 'active' });
    expect(organismIdFrom('/v1/profile?tab=organisms&org=3f2a-b1&ws=1')).toBe('3f2a-b1');
  });
});

describe('each side sees what the other chose', () => {
  it('only blockers and risks go up, decisions when chosen, and nothing after leaving', async () => {
    await write(project, 'carol', [
      { kind: 'blocker', title: 'The test bench is broken', detail: 'Since Monday' }, { kind: 'risk', title: 'The supplier may be late' },
      { kind: 'open', title: 'Order lunch' }, { kind: 'task', title: 'Write the tender' }, { kind: 'decision', title: 'We use the old casing', detail: 'It is certified' },
    ]);
    await link();
    const seen = async () => JSON.stringify((await readUnitView(deps, as('bob'), unit)).teams);
    let text = await seen();
    expect(text).toContain('The test bench is broken');
    expect(text).toContain('The supplier may be late');
    for (const hidden of ['Order lunch', 'Write the tender', 'old casing', 'carol']) expect(text).not.toContain(hidden);
    await setUnitShares(deps, as('alice'), project, { decisions: true, blockers: false });
    text = await seen();
    expect(text).toContain('We use the old casing');
    expect(text).not.toContain('The test bench is broken');
    await expect(setUnitShares(deps, as('bob'), project, { blockers: true })).rejects.toEqual(refused('NOT_FOUND'));
    expect(await leaveUnit(deps, as('alice'), project)).toMatchObject({ left: true });
    expect((await readUnitView(deps, as('bob'), unit)).teams).toEqual([]);
    expect(await notes('bob')).toContain('team_unit_left');
  });

  it('an archived team is not in the unit while it is archived', async () => {
    await link();
    await storage.updateOrganism(project, { archived: true } as Parameters<typeof storage.updateOrganism>[1]);
    expect((await readUnitView(deps, as('bob'), unit)).teams).toEqual([]);
  });
});

describe('a blocker is taken by somebody', () => {
  let item = '';
  beforeEach(async () => {
    [item] = await write(project, 'carol', [{ kind: 'blocker', title: 'The test bench is broken', detail: 'Since Monday' }]);
    await link();
  });

  it('the unit takes it for a member, the team sees who and the answer, and its owner is told', async () => {
    expect(await unitWaiting(deps, as('bob'))).toMatchObject([{ organism_id: unit, needs: 'blocker', count: 1, first: 'The test bench is broken' }]);
    expect(await takeBlocker(deps, as('bob'), unit, { team: project, item, who: 'dave' })).toMatchObject({ who: 'dave', answer: '' });
    expect(await unitWaiting(deps, as('bob'))).toEqual([]);
    const mine = async () => (await readUnitView(deps, as('carol'), project)).unit!.blockers[0];
    expect((await mine()).taken).toMatchObject({ who: 'dave', answer: '' });
    expect(await notes('carol')).toEqual(['team_blocker_taken']);
    await takeBlocker(deps, as('bob'), unit, { team: project, item, answer: 'A new bench comes on Friday' });
    expect((await mine()).taken).toMatchObject({ who: 'dave', answer: 'A new bench comes on Friday' });
    expect(await notes('carol')).toEqual(expect.arrayContaining(['team_blocker_taken', 'team_blocker_answered']));
    // The team's own record is the team's: the unit's answer did not close it.
    expect((await mine()).done).toBe(false);
  });

  it('only a lead of the unit takes it, for a member of the unit, once, and only what is shown', async () => {
    await expect(takeBlocker(deps, as('dave'), unit, { team: project, item })).rejects.toEqual(refused('LEADS_ONLY'));
    await expect(takeBlocker(deps, as('alice'), unit, { team: project, item })).rejects.toEqual(refused('NOT_FOUND'));
    await expect(takeBlocker(deps, as('bob'), unit, { team: project, item, who: 'carol' })).rejects.toEqual(refused('NOT_A_MEMBER'));
    const [open] = await write(project, 'alice', [{ kind: 'open', title: 'Order lunch' }]);
    await expect(takeBlocker(deps, as('bob'), unit, { team: project, item: open })).rejects.toEqual(refused('NOT_FOUND'));
    await takeBlocker(deps, as('bob'), unit, { team: project, item, who: 'dave' });
    await expect(takeBlocker(deps, as('bob'), unit, { team: project, item, who: 'bob' })).rejects.toEqual(refused('TAKEN'));
    await setUnitShares(deps, as('alice'), project, { blockers: false });
    await expect(takeBlocker(deps, as('bob'), unit, { team: project, item, answer: 'x' })).rejects.toEqual(refused('NOT_FOUND'));
  });

  it('what the unit took is its own blocker, so the unit above it sees it', async () => {
    const top = await makeTeam('erin', 'Whole company');
    await askUnit(deps, as('bob'), unit, { to: top });
    await answerTeam(deps, as('erin'), top, unit, { accept: true });
    expect((await readUnitView(deps, as('erin'), top)).teams![0].blockers).toEqual([]);
    await takeBlocker(deps, as('bob'), unit, { team: project, item });
    expect((await readUnitView(deps, as('erin'), top)).teams![0].blockers.map(b => b.title)).toEqual(['The test bench is broken']);
  });

  it('the days to a taking are shown from three on, for the unit as a whole', async () => {
    const more = await write(project, 'carol', [{ kind: 'blocker', title: 'No licence' }, { kind: 'risk', title: 'The supplier may be late' }]);
    await takeBlocker(deps, as('bob'), unit, { team: project, item });
    await takeBlocker(deps, as('bob'), unit, { team: project, item: more[0] });
    expect((await readUnitView(deps, as('bob'), unit)).days_to_taken).toBeNull();
    await takeBlocker(deps, as('bob'), unit, { team: project, item: more[1] });
    expect((await readUnitView(deps, as('bob'), unit)).days_to_taken).toBe(0);
  });
});

describe('a decision of the unit is answered', () => {
  let decision = '';
  beforeEach(async () => {
    [decision] = await write(unit, 'bob', [{ kind: 'decision', title: 'Every test report uses the same template', detail: 'Customers compare them' }]);
    await write(unit, 'bob', [{ kind: 'decision', title: 'The budget is cut' }]);
    await link();
  });

  it('only the marked one goes down; adopting copies it with where it came from', async () => {
    expect(await markForTeams(deps, as('bob'), unit, { decision, on: true })).toMatchObject({ on: true, teams: 1 });
    expect(await markForTeams(deps, as('bob'), unit, { decision, on: true })).toMatchObject({ on: true });
    expect((await notes('alice')).filter(t => t === 'team_unit_decision')).toHaveLength(1);
    const view = await readUnitView(deps, as('carol'), project);
    expect(view.unit!.decisions).toMatchObject([{ title: 'Every test report uses the same template', state: 'open' }]);
    expect(JSON.stringify(view)).not.toContain('budget');
    expect(await unitWaiting(deps, as('alice'))).toMatchObject([{ needs: 'decision', count: 1 }]);
    await expect(answerDecision(deps, as('carol'), project, { decision, adopt: true })).rejects.toEqual(refused('LEADS_ONLY'));
    await answerDecision(deps, as('alice'), project, { decision, adopt: true });
    expect(await unitWaiting(deps, as('alice'))).toEqual([]);
    expect((await readUnitView(deps, as('bob'), unit)).for_teams).toMatchObject([{ teams: [{ name: 'Harbour project', state: 'adopted' }] }]);
  });

  it('a no carries its reason to the unit, and a later yes replaces it', async () => {
    await markForTeams(deps, as('bob'), unit, { decision, on: true });
    await expect(answerDecision(deps, as('alice'), project, { decision, adopt: false })).rejects.toEqual(refused('INVALID_INPUT'));
    await answerDecision(deps, as('alice'), project, { decision, adopt: false, reason: 'The customer has its own template' });
    const answer = async () => (await readUnitView(deps, as('bob'), unit)).for_teams![0].teams[0];
    expect(await answer()).toMatchObject({ state: 'not_adopted', reason: 'The customer has its own template' });
    await new Promise(r => setTimeout(r, 5));
    await answerDecision(deps, as('alice'), project, { decision, adopt: true });
    expect(await answer()).toMatchObject({ state: 'adopted', reason: '' });
    await new Promise(r => setTimeout(r, 5));
    await answerDecision(deps, as('alice'), project, { decision, adopt: false, reason: 'Changed again' });
    expect(await answer()).toMatchObject({ state: 'not_adopted', reason: 'Changed again' });
  });

  it('an unmarked decision cannot be answered, and taking the mark away hides it', async () => {
    await expect(answerDecision(deps, as('alice'), project, { decision, adopt: true })).rejects.toEqual(refused('NOT_FOUND'));
    await expect(markForTeams(deps, as('dave'), unit, { decision, on: true })).rejects.toEqual(refused('LEADS_ONLY'));
    await expect(markForTeams(deps, as('bob'), unit, { decision: 'nothing', on: true })).rejects.toEqual(refused('NOT_FOUND'));
    await markForTeams(deps, as('bob'), unit, { decision, on: true });
    await markForTeams(deps, as('bob'), unit, { decision, on: false });
    expect((await readUnitView(deps, as('alice'), project)).unit!.decisions).toEqual([]);
  });
});

describe('what stays when something is gone', () => {
  it('a deleted team leaves the unit, and a deleted unit leaves its teams', async () => {
    await link();
    await deleteOrganismRecords(storage, config.nodeId, project, config);
    expect((await readTeamRecord(storage, unit))!.parts).toEqual([]);
    const second = await makeTeam('bob', 'Second project');
    await askUnit(deps, as('bob'), second, { to: unit });
    await deleteOrganismRecords(storage, config.nodeId, unit, config);
    expect((await readTeamRecord(storage, second))!.partOf).toBeUndefined();
  });

  it('two teams that ask at the same moment are both in the unit\'s record', async () => {
    const others = [await makeTeam('erin', 'One'), await makeTeam('erin', 'Two'), await makeTeam('erin', 'Three')];
    await Promise.all(others.map(o => askUnit(deps, as('erin'), o, { to: unit })));
    expect((await readTeamRecord(storage, unit))!.parts!.map(p => p.organism_id).sort()).toEqual([...others].sort());
  });

  it('the team status of one team names the unit and what waits', async () => {
    await write(project, 'alice', [{ kind: 'blocker', title: 'No licence' }]);
    await link();
    const mine = await teamStatusForCaller(deps, as('alice'), project);
    expect(mine.ok && mine.teams[0].unit).toMatchObject({ name: 'Software unit', state: 'active' });
    const theirs = await teamStatusForCaller(deps, as('bob'), unit);
    expect(theirs.ok && theirs.teams[0].unit_waiting).toEqual([{ needs: 'blocker', count: 1, first: 'No licence' }]);
  });
});

describe('a team made before the fields existed', () => {
  it('refuses a blocker until the start step adds the fields, and only its own locks change', async () => {
    const record = (await readTeamRecord(storage, project))!;
    const key = `organism.${project}.w.${record.workspaces.shared}.shared.items`;
    const lock = (await storage.listSchemas('organism.')).find(l => l.keyPattern === key)!;
    const added = ['kind', 'from', 'answer'];
    const old = Object.fromEntries(Object.entries((lock.schemaJson as { properties: Record<string, unknown> }).properties).filter(([k]) => !added.includes(k)));
    await storage.setSchema({ ...lock, schemaJson: { ...lock.schemaJson, properties: old } });
    const foreign = `organism.${project}.w.ws-other.shared.items`;
    await storage.setSchema({ ...lock, keyPattern: foreign, schemaJson: { ...lock.schemaJson, properties: old } });
    await expect(proposeToTeam(deps, as('alice'), project, [{ kind: 'blocker', title: 'No licence' }], true)).rejects.toThrow(/schema/);
    expect(await addTeamKitFieldsAtStart(storage)).toEqual([key]);
    expect(await addTeamKitFieldsAtStart(storage)).toEqual([]);
    const r = await proposeToTeam(deps, as('alice'), project, [{ kind: 'blocker', title: 'No licence' }], true);
    expect(r.written).toHaveLength(1);
  });
});
