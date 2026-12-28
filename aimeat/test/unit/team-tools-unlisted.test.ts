/**
 * @file test/unit/team-tools-unlisted.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An unlisted app that one team uses, seen from the other teams of the same unit
 *   (services/team/tools.ts candidatesFor): it is not among their candidates. Beside it, what stays: the
 *   using team's own list, taking the app into use by its address, an app the unit took into use for all,
 *   the maker's own candidates, an app that belongs to the team, and listed and community apps.
 * @usage cd aimeat && pnpm exec vitest run test/unit/team-tools-unlisted.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (Jouni, 2026-12-28).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { teamSetupForCaller } from '../../src/services/team/for-caller.js';
import { answerTeam, askUnit } from '../../src/services/team/unit-links.js';
import { readTeamTools, useForEveryone, useTool } from '../../src/services/team/tools.js';

let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };
let project = '', other = '', unit = '';
const ghii = (name: string) => `${name}@${config.nodeId}`;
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
async function app(owner: string, filename: string, name: string, extra: Record<string, unknown> = {}): Promise<void> {
  const now = new Date().toISOString();
  await storage.createApp({
    ownerGaii: ghii(owner), ownerName: owner, filename, versionNumber: 1, manifest: { description: '', tags: [], name },
    mimeType: 'text/html', size: 6, payload: Buffer.from('<html>').toString('base64'), publicRead: true, access: 'signed-in', createdAt: now, updatedAt: now, ...extra,
  } as never);
}
const offered = async (who: string, org: string, q?: string) => (await readTeamTools(deps, as(who), org, q ? { q } : {})).candidates.map(c => c.app).sort();

// alice leads the project and erin the other team, both under bob's unit; dave makes the apps.
beforeEach(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  for (const n of ['alice', 'bob', 'dave', 'erin']) await account(n);
  project = await makeTeam('alice', 'Harbour project');
  other = await makeTeam('erin', 'Web shop');
  unit = await makeTeam('bob', 'Customer work');
  for (const [org, lead] of [[project, 'alice'], [other, 'erin']]) {
    await askUnit(deps, as(lead), org, { to: unit });
    await answerTeam(deps, as('bob'), unit, org, { accept: true });
  }
  await app('dave', 'secret-plan.html', 'Secret plan', { parked: true });
  await app('dave', 'hours.html', 'Hour log');
  await app('dave', 'pilot.html', 'Pilot tool', { parked: true, community: true });
});

describe('an unlisted app that one team uses', () => {
  it('is not a candidate of the other teams of the unit, nor of the unit, also when they search for it', async () => {
    await useTool(deps, as('alice'), project, { app: 'dave/secret-plan.html' });
    for (const [who, org] of [['erin', other], ['bob', unit]]) {
      expect(await offered(who, org)).not.toContain('dave/secret-plan.html');
      expect(await offered(who, org, 'secret')).toEqual([]);
    }
  });

  it('usage: it stays in the list of the team that uses it, and another team takes it into use by its address', async () => {
    await useTool(deps, as('alice'), project, { app: 'dave/secret-plan.html', note: 'The plan' });
    expect((await readTeamTools(deps, as('alice'), project)).tools).toMatchObject([{ app: 'dave/secret-plan.html', used: { note: 'The plan' } }]);
    expect(await useTool(deps, as('erin'), other, { app: 'dave/secret-plan.html' })).toMatchObject({ name: 'Secret plan', teams: 2 });
    expect((await readTeamTools(deps, as('erin'), other)).tools.map(t => t.app)).toEqual(['dave/secret-plan.html']);
  });

  it('usage: what the unit took into use for all its teams is in every team\'s list', async () => {
    await useForEveryone(deps, as('bob'), unit, { app: 'dave/secret-plan.html', on: true });
    expect((await readTeamTools(deps, as('erin'), other)).tools).toMatchObject([{ app: 'dave/secret-plan.html', from_unit: expect.any(String) }]);
  });

  it('usage: its maker sees it among the candidates of a team of their own', async () => {
    await app('erin', 'mine.html', 'My own', { parked: true });
    await useTool(deps, as('erin'), other, { app: 'erin/mine.html' });
    const second = await makeTeam('erin', 'Second team');
    await askUnit(deps, as('erin'), second, { to: unit });
    await answerTeam(deps, as('bob'), unit, second, { accept: true });
    expect(await offered('erin', second)).toContain('erin/mine.html');
    expect(await offered('alice', project)).not.toContain('erin/mine.html');
  });

  it('usage: one that belongs to the team itself stays a candidate there', async () => {
    await useTool(deps, as('alice'), project, { app: 'dave/secret-plan.html' });
    const row = (await storage.getAppIdentityByName('dave', 'secret-plan.html'))!;
    storage.listAppsOfOrganism = async (org: string) => (org === other ? [row] : []);
    expect(await offered('erin', other)).toContain('dave/secret-plan.html');
    expect(await offered('bob', unit)).not.toContain('dave/secret-plan.html');
  });
});

describe('usage: a listed and a community app that one team uses', () => {
  it('are candidates of the other teams, with the number of teams', async () => {
    await useTool(deps, as('alice'), project, { app: 'dave/hours.html' });
    await useTool(deps, as('alice'), project, { app: 'dave/pilot.html' });
    const { candidates } = await readTeamTools(deps, as('erin'), other);
    expect(candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ app: 'dave/hours.html', teams: 1 }), expect.objectContaining({ app: 'dave/pilot.html', teams: 1 }),
    ]));
  });
});
