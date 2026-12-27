/**
 * @file test/unit/team-tools-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a read of one team's apps costs on a node with many teams, how often an app's maker
 *   hears of the same app from one account, and who ends an app that a lead took into use for every team
 *   of a unit (services/team/tools.ts, tools-store.ts).
 * @usage pnpm exec vitest run test/unit/team-tools-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (secaudit-80b).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readTeamTools, stopTool, useForEveryone, useTool } from '../../src/services/team/tools.js';
import { appUse, useKey, writeUse } from '../../src/services/team-record/tools-store.js';
import { answerTeam, askUnit } from '../../src/services/team/unit-links.js';
import { makeTeamWorld, type TeamWorld } from '../helpers/team-world.js';

const APP = { app: 'dave/hours.html' };
let w: TeamWorld;
let project = '';
let other = '';
let unit = '';

/** alice leads the project, erin another team, bob the unit both belong to, where carol is a member. dave makes the apps. */
beforeEach(async () => {
  w = await makeTeamWorld();
  project = await w.team('alice', 'Harbour project');
  other = await w.team('erin', 'Web shop');
  unit = await w.team('bob', 'Customer work');
  await w.join(unit, 'bob', 'carol');
  await w.app('dave', 'hours.html', 'Hour log');
  for (const [org, lead] of [[project, 'alice'], [other, 'erin']]) {
    await askUnit(w.deps, w.as(lead), org, { to: unit });
    await answerTeam(w.deps, w.as('bob'), unit, org, { accept: true });
  }
});

describe('the cost of one team\'s list', () => {
  const FOREIGN = 400;
  /** The reads of organisms and app identities one list makes. */
  async function readsOf(run: () => Promise<unknown>): Promise<number> {
    const spies = [vi.spyOn(w.storage, 'getOrganism'), vi.spyOn(w.storage, 'getAppIdentity')];
    await run();
    const n = spies.reduce((t, s) => t + s.mock.calls.length, 0);
    for (const s of spies) s.mockRestore();
    return n;
  }

  it('does not grow with the teams and apps of the rest of the node, and the count stays right', async () => {
    await useTool(w.deps, w.as('alice'), project, APP);
    await useTool(w.deps, w.as('erin'), other, APP);
    const list = () => readTeamTools(w.deps, w.as('alice'), project);
    const before = await readsOf(list);
    const at = new Date().toISOString();
    for (let i = 0; i < FOREIGN; i++) await writeUse(w.storage, `far-${i}`, `far-app-${i}`, () => ({ organism_id: `far-${i}`, app_id: `far-app-${i}`, by: 'erin', at }));
    const after = await readsOf(list);
    expect(after).toBeLessThan(before + FOREIGN / 10);
    const adding = await readsOf(() => useTool(w.deps, w.as('alice'), project, { ...APP, note: 'Hours' }));
    expect(adding).toBeLessThan(FOREIGN / 10);
    expect((await list()).tools).toMatchObject([{ name: 'Hour log', teams: 2, state: 'team' }]);
  });

  it('an app of the teams around is offered with the number of teams that use it, and a change shows at once', async () => {
    await useTool(w.deps, w.as('erin'), other, APP);
    expect((await readTeamTools(w.deps, w.as('alice'), project)).candidates).toMatchObject([{ app: 'dave/hours.html', teams: 1 }]);
    await useTool(w.deps, w.as('carol'), unit, APP);
    expect((await readTeamTools(w.deps, w.as('alice'), project)).candidates).toMatchObject([{ app: 'dave/hours.html', teams: 2 }]);
    await stopTool(w.deps, w.as('erin'), other, APP);
    expect((await readTeamTools(w.deps, w.as('alice'), project)).candidates).toMatchObject([{ app: 'dave/hours.html', teams: 1 }]);
    await useForEveryone(w.deps, w.as('bob'), unit, { ...APP, on: true });
    expect((await readTeamTools(w.deps, w.as('alice'), project)).tools).toMatchObject([{ teams: 3, state: 'everyone', from_unit: 'Customer work' }]);
    expect((await appUse(w.storage)).get(useKey(w.ghii('dave'), 'hours.html'))!.teams).toHaveLength(3);
  });
});

describe('a node of two processes', () => {
  /** The same database seen by another process: it shares the rows, and nothing this process keeps in memory. */
  const otherProcess = () => ({
    config: w.config,
    storage: new Proxy(w.storage, { get: (t, k) => { const v: unknown = Reflect.get(t, k, t); return typeof v === 'function' ? v.bind(t) : v; } }),
  });
  const names = async (deps: TeamWorld['deps'], org = project, who = 'alice') => (await readTeamTools(deps, w.as(who), org)).tools.map(t => t.name);

  it('an app added or taken out through one is so in the team\'s own list in the other at once', async () => {
    const second = otherProcess();
    expect(await names(second)).toEqual([]);
    await useTool(w.deps, w.as('alice'), project, APP);
    expect(await names(second)).toEqual(['Hour log']);
    expect((await readTeamTools(second, w.as('alice'), project)).tools).toMatchObject([{ state: 'team', teams: 1 }]);
    await stopTool(w.deps, w.as('alice'), project, APP);
    expect(await names(second)).toEqual([]);
  });

  it('and so is one that the unit took into use for all its teams', async () => {
    const second = otherProcess();
    expect(await names(second)).toEqual([]);
    await useForEveryone(w.deps, w.as('bob'), unit, { ...APP, on: true });
    expect((await readTeamTools(second, w.as('alice'), project)).tools).toMatchObject([{ name: 'Hour log', state: 'everyone', teams: 3, from_unit: 'Customer work' }]);
    await useForEveryone(w.deps, w.as('bob'), unit, { ...APP, on: false });
    expect(await names(second)).toEqual([]);
  });
});

describe('the apps a team is offered', () => {
  it('hold the one that the unit above its unit took into use for all its teams, and not that unit\'s own', async () => {
    const division = await w.team('carol', 'Division');
    await askUnit(w.deps, w.as('bob'), unit, { to: division });
    await answerTeam(w.deps, w.as('carol'), division, unit, { accept: true });
    await w.app('dave', 'own.html', 'Division log');
    await useTool(w.deps, w.as('carol'), division, { app: 'dave/own.html' });
    await useForEveryone(w.deps, w.as('carol'), division, { ...APP, on: true });
    expect((await readTeamTools(w.deps, w.as('bob'), unit)).tools).toMatchObject([{ name: 'Hour log', teams: 2 }]);
    const { candidates } = await readTeamTools(w.deps, w.as('alice'), project);
    expect(candidates).toHaveLength(1);
    expect(candidates).toMatchObject([{ app: 'dave/hours.html', teams: 2 }]);
  });
});

describe('how often the maker hears', () => {
  it('taking an app into use and out again in a loop tells the maker a bounded number of times', async () => {
    for (let i = 0; i < 25; i++) { await useTool(w.deps, w.as('alice'), project, APP); await stopTool(w.deps, w.as('alice'), project, APP); }
    const n = (await w.notices('dave', 'team_tool_used')).length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(15);
    // Another account's team is heard of all the same.
    await useTool(w.deps, w.as('erin'), other, APP);
    expect(await w.notices('dave', 'team_tool_used')).toHaveLength(n + 1);
  });
});

describe('an app a lead took into use for all the unit\'s teams', () => {
  const shown = async () => (await readTeamTools(w.deps, w.as('alice'), project)).tools.length;
  beforeEach(async () => {
    await useTool(w.deps, w.as('carol'), unit, APP);
    await useForEveryone(w.deps, w.as('bob'), unit, { ...APP, on: true });
  });

  it('stays when the member who first added it takes it out, and the list says they cannot', async () => {
    await expect(stopTool(w.deps, w.as('carol'), unit, APP)).rejects.toMatchObject({ status: 403, code: 'LEADS_ONLY' });
    expect(await shown()).toBe(1);
    expect((await readTeamTools(w.deps, w.as('carol'), unit)).tools[0].can_remove).toBe(false);
  });

  it('is ended by a lead, and the member takes out their own when it is not for everyone', async () => {
    await useForEveryone(w.deps, w.as('bob'), unit, { ...APP, on: false });
    expect(await stopTool(w.deps, w.as('carol'), unit, APP)).toMatchObject({ removed: true });
    await useForEveryone(w.deps, w.as('bob'), unit, { ...APP, on: true });
    expect(await stopTool(w.deps, w.as('bob'), unit, APP)).toMatchObject({ removed: true });
    expect(await shown()).toBe(0);
  });
});
