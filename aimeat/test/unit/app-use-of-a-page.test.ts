/**
 * @file test/unit/app-use-of-a-page.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The lists that say how many teams use an app read the teams of the apps they show and no
 *   others: a page of the App Catalog (services/app/organism-binding/listing.ts), an organism's app list
 *   (organism-wall.ts) and the similar apps (similar.ts). What they say of each app stays the same, an app
 *   that a unit took into use for all its teams included.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-use-of-a-page.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 88, F-3).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listingFactsOf } from '../../src/services/app/organism-binding/listing.js';
import { organismWall } from '../../src/services/app/organism-wall.js';
import { similarApps } from '../../src/services/app/similar.js';
import { appUse, stateOf, useKey, writeUse } from '../../src/services/team-record/tools-store.js';
import { useForEveryone, useTool } from '../../src/services/team/tools.js';
import { answerTeam, askUnit } from '../../src/services/team/unit-links.js';
import { makeTeamWorld, type TeamWorld } from '../helpers/team-world.js';

const OTHERS = 30;
const WORDS = 'Log the working hours of a customer project.';
let w: TeamWorld;
let project = '';
let unit = '';

async function app(filename: string, description: string, access: string): Promise<void> {
  const at = new Date().toISOString();
  await w.storage.createApp({
    ownerGaii: w.ghii('dave'), ownerName: 'dave', filename, versionNumber: 1, manifest: { name: filename, description, tags: [] },
    mimeType: 'text/html', size: 6, payload: Buffer.from('<html>').toString('base64'), publicRead: true, access, createdAt: at, updatedAt: at,
  } as never);
}

/** alice leads the project, bob the unit it belongs to. dave's apps: one the project uses, one the unit uses for all its teams, one nobody uses. */
beforeEach(async () => {
  w = await makeTeamWorld();
  project = await w.team('alice', 'Harbour project');
  unit = await w.team('bob', 'Customer work');
  await askUnit(w.deps, w.as('alice'), project, { to: unit });
  await answerTeam(w.deps, w.as('bob'), unit, project, { accept: true });
  await app('hours.html', WORDS, 'signed-in');
  await app('all-hours.html', WORDS, 'signed-in');
  await app('team-hours.html', WORDS, `organism:${project}`);
  await useTool(w.deps, w.as('alice'), project, { app: 'dave/hours.html' });
  await useForEveryone(w.deps, w.as('bob'), unit, { app: 'dave/all-hours.html', on: true });
  await useTool(w.deps, w.as('alice'), project, { app: 'dave/team-hours.html' });
});

/** OTHERS teams elsewhere on the node, each with an app of its own in use. */
async function manyElsewhere(): Promise<void> {
  const at = new Date().toISOString();
  for (let i = 0; i < OTHERS; i++) {
    await app(`far-${i}.html`, 'Collect recipes.', 'signed-in');
    const id = (await w.storage.getAppIdentityByName('dave', `far-${i}.html`))!.appId;
    await writeUse(w.storage, `far-${i}`, id, () => ({ organism_id: `far-${i}`, app_id: id, by: 'erin', at }));
  }
}
/** What `run` answers, with how many organisms and app ids it read one by one. */
async function counted<T>(run: () => Promise<T>): Promise<{ out: T; reads: number }> {
  const spies = [vi.spyOn(w.storage, 'getOrganism'), vi.spyOn(w.storage, 'getAppIdentity')];
  const out = await run();
  const reads = spies.reduce((n, s) => n + s.mock.calls.length, 0);
  for (const s of spies) s.mockRestore();
  return { out, reads };
}

const page = async (files: string[]) => {
  const facts = await listingFactsOf(w.storage, w.config.nodeId, files.map(filename => ({ ownerGaii: w.ghii('dave'), filename })), { principal: w.ghii('carol'), owner: 'carol', operator: false });
  return Object.fromEntries(files.map(f => [f, facts.get(`${w.ghii('dave')} ${f}`)?.team_use]));
};
const wall = async () => {
  const r = await organismWall(w.deps, { sub: w.ghii('alice'), owner: 'alice' }, project, 'en');
  if (!r.ok) throw new Error(r.message);
  return r.wall.apps.map(a => ({ app: a.filename, state: a.state, teams: a.teams_using }));
};
const similar = async () => (await similarApps(w.deps, { auth: { sub: 'carol', owner: 'carol' }, ownerGhii: w.ghii('carol') }, 'log the hours of a customer project'))
  .map(r => ({ app: r.app, state: r.state, teams: r.teams })).sort((a, b) => a.app.localeCompare(b.app));

describe('how many teams use an app, in a list', () => {
  it.each([
    ['a page of the App Catalog', () => page(['hours.html'])],
    ['an organism\'s app list', wall],
    ['the similar apps', similar],
  ])('costs nothing for the teams and apps the list does not show: %s', async (_name, read: () => Promise<unknown>) => {
    const before = await counted(read);
    await manyElsewhere();
    const after = await counted(read);
    expect(after.out).toEqual(before.out);
    expect(after.reads).toBe(before.reads);
  });

  it('is the same as in the read of every app: used by one team, by all teams of a unit, and by none', async () => {
    await manyElsewhere();
    await app('idle.html', 'Collect recipes.', 'signed-in');
    const files = ['hours.html', 'all-hours.html', 'idle.html', 'far-3.html'];
    const all = await appUse(w.storage);
    const expected = Object.fromEntries(files.map(f => { const u = all.get(useKey(w.ghii('dave'), f)); return [f, { state: stateOf(u), teams: u?.teams.length ?? 0 }]; }));
    expect(await page(files)).toEqual(expected);
    expect(expected).toMatchObject({ 'hours.html': { state: 'team', teams: 1 }, 'all-hours.html': { state: 'everyone', teams: 2 }, 'idle.html': { state: 'none', teams: 0 } });
    expect(await wall()).toEqual([{ app: 'team-hours.html', state: 'team', teams: 1 }]);
    expect(await similar()).toEqual([{ app: 'dave/all-hours.html', state: 'everyone', teams: 2 }, { app: 'dave/hours.html', state: 'team', teams: 1 }]);
  });
});
