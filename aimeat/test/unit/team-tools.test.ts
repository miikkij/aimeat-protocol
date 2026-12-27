/**
 * @file test/unit/team-tools.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The apps a team uses (services/team/tools.ts, tools-store.ts) and the apps that already do
 *   what somebody is about to build (services/app/similar.ts), on an in-memory node: who takes an app into
 *   use and who takes it out, that nobody reads the name of an app they cannot open, the state that
 *   follows from use, what a deleted team and a deleted app leave, two takers at once, and the comparison.
 * @usage pnpm exec vitest run test/unit/team-tools.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { teamSetupForCaller, teamStatusForCaller } from '../../src/services/team/for-caller.js';
import { readTeamRecord } from '../../src/services/team-record/record.js';
import { grantsOf } from '../../src/services/team/internal/setup.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { deleteOrganismRecords } from '../../src/services/organism/lifecycle.js';
import { answerTeam, askUnit } from '../../src/services/team/unit-links.js';
import { readTeamTools, stopTool, useForEveryone, useTool } from '../../src/services/team/tools.js';
import { appUse, forgetAppUse, stateOf, useKey } from '../../src/services/team-record/tools-store.js';
import { similarApps } from '../../src/services/app/similar.js';
import { nodeTeamsView } from '../../src/services/node-admin/teams-view.js';
import { buildAppdevOverview } from '../../src/services/appdev/overview.js';
import { buildTeamPrompt } from '../../src/services/team/prompt.js';
import { readerFor } from '../../src/services/classification/reader.js';

let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };
let project = '';
let other = '';
let unit = '';
const ghii = (name: string) => `${name}@${config.nodeId}`;
const as = (name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, config.nodeId, storage);
const asker = (name: string) => ({ auth: { sub: name, owner: name, roles: ['owner'] }, ownerGhii: ghii(name) });

async function account(name: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
  await storage.createGHII({ username: name, nodeId: config.nodeId, ghii: ghii(name), displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, locale: 'en', createdAt: now, updatedAt: now });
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
async function app(owner: string, filename: string, manifest: { name: string; description?: string; tags?: string[] }, access = 'signed-in'): Promise<void> {
  const now = new Date().toISOString();
  await storage.createApp({
    ownerGaii: ghii(owner), ownerName: owner, filename, versionNumber: 1, manifest: { description: '', tags: [], ...manifest },
    mimeType: 'text/html', size: 6, payload: Buffer.from('<html>').toString('base64'), publicRead: true, access, createdAt: now, updatedAt: now,
  } as never);
}
const notes = async (name: string) => (await storage.listAllMemory({ prefix: 'notif.', limit: 200 })).items
  .filter(r => r.ownerGaii === ghii(name)).map(r => (r.value as { type?: string }).type).filter(t => String(t).startsWith('team_tool'));
const refused = (code: string) => expect.objectContaining({ code });
const names = (v: { tools: { name: string }[] }) => v.tools.map(x => x.name).sort();

// alice leads the project and carol is in it; erin leads another team; bob leads the unit; dave makes the apps.
beforeEach(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  for (const n of ['alice', 'bob', 'carol', 'dave', 'erin']) await account(n);
  project = await makeTeam('alice', 'Harbour project');
  other = await makeTeam('erin', 'Web shop');
  unit = await makeTeam('bob', 'Customer work');
  await join(project, 'alice', 'carol');
  await app('dave', 'hours.html', { name: 'Hour log', description: 'Log the working hours of a customer project and see the weekly total' });
});
const linkBoth = async () => {
  for (const [org, lead] of [[project, 'alice'], [other, 'erin']]) {
    await askUnit(deps, as(lead), org, { to: unit });
    await answerTeam(deps, as('bob'), unit, org, { accept: true });
  }
};

describe('a team takes an app into use', () => {
  it('any member adds it, the maker is told once, and the state follows from the teams', async () => {
    expect(await useTool(deps, as('carol'), project, { app: 'dave/hours.html', note: 'Weekly hours' })).toMatchObject({ name: 'Hour log', teams: 1 });
    expect(await useTool(deps, as('alice'), project, { app: 'dave/hours' })).toMatchObject({ teams: 1 });
    expect(await notes('dave')).toEqual(['team_tool_used']);
    const view = await readTeamTools(deps, as('alice'), project);
    expect(view.tools).toMatchObject([{ app: 'dave/hours.html', made_by: 'dave', state: 'team', teams: 1, used: { by: 'carol', note: 'Weekly hours' }, can_remove: true, from_unit: null }]);
    await useTool(deps, as('erin'), other, { app: 'dave/hours.html' });
    expect((await readTeamTools(deps, as('carol'), project)).tools[0].teams).toBe(2);
    expect((await nodeTeamsView(storage, { now: Date.now() })).apps).toEqual({ used: 1, by_many: 1 });
  });

  it('a note is changed, and an empty one clears it, without a new taker', async () => {
    await useTool(deps, as('carol'), project, { app: 'dave/hours.html', note: 'Weekly hours' });
    await useTool(deps, as('alice'), project, { app: 'dave/hours.html', note: '' });
    expect((await readTeamTools(deps, as('carol'), project)).tools[0].used).toMatchObject({ by: 'carol', note: '' });
  });

  it('two members who add at the same moment leave one record, and both apps of two adds stay', async () => {
    await app('dave', 'risks.html', { name: 'Risk list' });
    await Promise.all([useTool(deps, as('alice'), project, { app: 'dave/hours.html' }), useTool(deps, as('carol'), project, { app: 'dave/hours.html', note: 'N' }), useTool(deps, as('carol'), project, { app: 'dave/risks.html' })]);
    expect(names(await readTeamTools(deps, as('alice'), project))).toEqual(['Hour log', 'Risk list']);
    expect((await readTeamTools(deps, as('alice'), project)).tools.find(x => x.name === 'Hour log')!.used!.note).toBe('N');
  });

  it('somebody outside the team neither reads nor adds', async () => {
    await expect(readTeamTools(deps, as('dave'), project)).rejects.toMatchObject({ status: 404 });
    await expect(useTool(deps, as('dave'), project, { app: 'dave/hours.html' })).rejects.toMatchObject({ status: 404 });
    expect((await appUse(storage)).size).toBe(0);
  });

  it('an app the whole team cannot open is refused, and a private one is not even named', async () => {
    await app('carol', 'mine.html', { name: 'Own notes' }, `organism:${other}`);
    await app('dave', 'secret.html', { name: 'Secret' }, `organism:${other}`);
    await expect(useTool(deps, as('carol'), project, { app: 'carol/mine.html' })).rejects.toEqual(refused('NOT_OPEN_TO_TEAM'));
    await expect(useTool(deps, as('alice'), project, { app: 'dave/secret.html' })).rejects.toEqual(refused('APP_NOT_FOUND'));
    await expect(useTool(deps, as('alice'), project, { app: 'dave/no-such.html' })).rejects.toEqual(refused('APP_NOT_FOUND'));
  });

  it('an app whose owner narrows it later is counted, never named', async () => {
    await useTool(deps, as('carol'), project, { app: 'dave/hours.html' });
    const row = (await storage.listApps({ ownerGaii: ghii('dave'), viewerGhii: ghii('dave'), limit: 10 })).apps[0];
    await storage.setAppAccess(row.ownerGaii, row.filename, `organism:${other}`);
    const view = await readTeamTools(deps, as('alice'), project);
    expect(view).toMatchObject({ tools: [], not_open_to_you: 1 });
    expect(JSON.stringify(view)).not.toContain('Hour log');
  });

  it('whoever added it or a lead takes it out; another member does not', async () => {
    await join(project, 'alice', 'erin');
    await useTool(deps, as('carol'), project, { app: 'dave/hours.html' });
    await expect(stopTool(deps, as('erin'), project, { app: 'dave/hours.html' })).rejects.toEqual(refused('LEADS_ONLY'));
    expect(await stopTool(deps, as('alice'), project, { app: 'dave/hours.html' })).toMatchObject({ removed: true });
    await expect(stopTool(deps, as('alice'), project, { app: 'dave/hours.html' })).rejects.toEqual(refused('NOT_FOUND'));
    expect((await readTeamTools(deps, as('carol'), project)).tools).toEqual([]);
  });

  it('the candidates are apps the whole team can open and does not use yet', async () => {
    await app('carol', 'mine.html', { name: 'Own notes' }, `organism:${other}`);
    await app('carol', 'open.html', { name: 'Open list' });
    await app('erin', 'team.html', { name: 'Team board' }, `organism:${project}`);
    expect((await readTeamTools(deps, as('carol'), project)).candidates.map(c => c.name).sort()).toEqual(['Open list', 'Team board']);
    await useTool(deps, as('carol'), project, { app: 'erin/team.html' });
    expect((await readTeamTools(deps, as('carol'), project)).candidates.map(c => c.name)).toEqual(['Open list']);
  });

  it('a maker of more apps than one answer holds gets a short list that says so, and finds any of them by a word', async () => {
    for (let i = 0; i < 230; i++) await app('carol', `n${i}.html`, { name: i === 0 ? 'Crane booking' : `Trial ${i}` });
    const short = await readTeamTools(deps, as('carol'), project, { limit: 20 });
    expect([short.candidates.length, short.more_candidates]).toEqual([20, true]);
    expect((await readTeamTools(deps, as('carol'), project)).more_candidates).toBe(true);
    const found = await readTeamTools(deps, as('carol'), project, { limit: 20, q: 'crane' });
    expect([found.candidates.map(c => c.name), found.more_candidates]).toEqual([['Crane booking'], false]);
    expect((await readTeamTools(deps, as('carol'), project, { limit: Number('x') })).candidates.length).toBeGreaterThan(20);
  });
});

describe('a unit takes an app into use for all its teams', () => {
  it('its lead is offered what its teams use, and a team what the other teams of the unit use, the most used first', async () => {
    await linkBoth();
    await app('dave', 'closed.html', { name: 'Closed list' }, `organism:${project}`);
    await app('bob', 'own.html', { name: 'Lead notes' });
    await useTool(deps, as('carol'), project, { app: 'dave/hours.html' });
    await useTool(deps, as('carol'), project, { app: 'dave/closed.html' });
    const offered = async (who: string, org: string) => (await readTeamTools(deps, as(who), org)).candidates.map(c => [c.name, c.teams]);
    expect(await offered('bob', unit)).toEqual([['Hour log', 1], ['Lead notes', 0]]);
    expect(await offered('erin', other)).toEqual([['Hour log', 1]]);
    expect(await offered('carol', project)).toEqual([]);
    // In use for every team of the unit, it is offered to none of them.
    await useForEveryone(deps, as('bob'), unit, { app: 'dave/hours.html', on: true });
    expect(await offered('erin', other)).toEqual([]);
  });

  it('the teams read it as theirs, their leads are told once, and it can be ended', async () => {
    await linkBoth();
    expect(await useForEveryone(deps, as('bob'), unit, { app: 'dave/hours.html', on: true })).toMatchObject({ on: true, teams: 2 });
    await useForEveryone(deps, as('bob'), unit, { app: 'dave/hours.html', on: true });
    expect(await notes('alice')).toEqual(['team_tool_everyone']);
    expect(await notes('erin')).toEqual(['team_tool_everyone']);
    expect((await readTeamTools(deps, as('carol'), project)).tools).toMatchObject([{ name: 'Hour log', state: 'everyone', teams: 3, from_unit: 'Customer work', used: null, can_remove: false }]);
    expect((await nodeTeamsView(storage, { now: Date.now() })).apps).toEqual({ used: 1, by_many: 1 });
    await useForEveryone(deps, as('bob'), unit, { app: 'dave/hours.html', on: false });
    expect((await readTeamTools(deps, as('carol'), project)).tools).toEqual([]);
    expect((await readTeamTools(deps, as('bob'), unit)).tools).toMatchObject([{ state: 'team', teams: 1, for_our_teams: false }]);
  });

  it('only the unit\'s lead, only with teams, and only an app everybody signed in can open', async () => {
    await expect(useForEveryone(deps, as('bob'), unit, { app: 'dave/hours.html', on: true })).rejects.toEqual(refused('NO_TEAMS'));
    await linkBoth();
    await join(unit, 'bob', 'dave');
    await expect(useForEveryone(deps, as('dave'), unit, { app: 'dave/hours.html', on: true })).rejects.toMatchObject({ status: 403 });
    await app('bob', 'unit-only.html', { name: 'Unit board' }, `organism:${unit}`);
    await expect(useForEveryone(deps, as('bob'), unit, { app: 'bob/unit-only.html', on: true })).rejects.toEqual(refused('NOT_OPEN_TO_TEAM'));
    expect((await readTeamTools(deps, as('carol'), project)).tools).toEqual([]);
  });
});

describe('what ends', () => {
  it('a deleted team and a deleted app leave no record, and an archived team counts no more', async () => {
    await useTool(deps, as('carol'), project, { app: 'dave/hours.html' });
    await useTool(deps, as('erin'), other, { app: 'dave/hours.html' });
    const key = useKey(ghii('dave'), 'hours.html');
    await storage.updateOrganism(other, { archived: true } as never);
    expect((await appUse(storage)).get(key)!.teams).toEqual([project]);
    await deleteOrganismRecords(storage, config.nodeId, project, config);
    expect(stateOf((await appUse(storage)).get(key))).toBe('none');
    const left = async () => (await storage.listAllMemory({ ownerPrefix: 'team-tools', prefix: 'teamtool.', limit: 10 })).items.length;
    expect(await left()).toBe(1);
    await forgetAppUse(storage, (await storage.getAppIdentityByName('dave', 'hours.html'))!.appId);
    expect(await left()).toBe(0);
  });
});

describe('what an AI reads', () => {
  it('the read of one team and its prompt name the apps', async () => {
    await useTool(deps, as('carol'), project, { app: 'dave/hours.html', note: 'Weekly hours' });
    const status = await teamStatusForCaller(deps, as('alice'), project);
    expect(status.ok && status.teams[0].tools).toMatchObject([{ app: 'dave/hours.html', name: 'Hour log', used_for: 'Weekly hours', made_by: 'dave' }]);
    const prompt = await buildTeamPrompt(deps, as('alice'), project);
    expect(JSON.stringify(prompt)).toContain('Hour log: Weekly hours');
  });

  it('the research before a build names the similar apps the person may open, with their state', async () => {
    await app('dave', 'secret.html', { name: 'Secret hours', description: 'Log the working hours of a customer project' }, `organism:${other}`);
    await app('erin', 'recipes.html', { name: 'Recipes', description: 'Collect recipes for the weekend' });
    await useTool(deps, as('carol'), project, { app: 'dave/hours.html' });
    const rows = await similarApps(deps, asker('alice'), 'an app where people log the hours of a customer project');
    expect(rows).toMatchObject([{ app: 'dave/hours.html', made_by: 'dave', yours: false, state: 'team', teams: 1 }]);
    const overview = await buildAppdevOverview(storage, config, readerFor(deps, as('alice').auth), { needs: 'log hours of a customer project', asker: asker('alice') }) as { similar_apps?: { items: { app: string }[]; note: string } };
    expect(overview.similar_apps!.items.map(i => i.app)).toEqual(['dave/hours.html']);
    expect(overview.similar_apps!.note).toContain('BEFORE you build');
  });

  it('words every request has make nothing similar', async () => {
    expect(await similarApps(deps, asker('alice'), 'a simple app to make a new page')).toEqual([]);
    expect(await similarApps(deps, asker('alice'), 'a board game about pirates and treasure')).toEqual([]);
  });
});
