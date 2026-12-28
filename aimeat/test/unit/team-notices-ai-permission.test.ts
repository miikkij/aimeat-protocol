/**
 * @file test/unit/team-notices-ai-permission.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The notices of a team and what the permission to use AI allows. A person's AI reads their
 *   notices, so a notice about a place that is not open to every AI says that there is something and gives
 *   the link, and leaves out the title, the reason and the answer: the week's report, a decision for the
 *   teams, a blocker the unit takes and answers, and work that goes between two teams. Beside each, what
 *   stays: with no rule, or a rule that lets every AI in, the words are there.
 * @usage cd aimeat && pnpm exec vitest run test/unit/team-notices-ai-permission.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (Jouni, 2026-12-28).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { setPermission, type PermissionInput } from '../../src/services/ai-permission/service.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { teamSetupForCaller } from '../../src/services/team/for-caller.js';
import { finishWork, returnWork, sendWork, setIntake, takeWork } from '../../src/services/team/handovers.js';
import { grantsOf } from '../../src/services/team/internal/setup.js';
import { proposeToTeam } from '../../src/services/team/proposals.js';
import { markForTeams, takeBlocker } from '../../src/services/team/unit-acts.js';
import { answerTeam, askUnit } from '../../src/services/team/unit-links.js';
import { runTeamWeeklyReports } from '../../src/services/team/weekly-report.js';
import { readTeamRecord } from '../../src/services/team-record/record.js';

let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };
let project = '', unit = '';
let terms: { id: string }[] = [];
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
const write = async (org: string, who: string, item: Record<string, unknown>) => (await proposeToTeam(deps, as(who), org, [item], true)).written[0].record;
const rule = (who: string, org: string, input: PermissionInput) => setPermission(deps, as(who), org, { given_by: 'Erin Buyer', ...input });
const wsOf = async (org: string, space: 'shared' | 'decisions') => (await readTeamRecord(storage, org))!.workspaces[space];
interface Note { type?: string; title?: string; body?: string; link?: string }
const heard = async (name: string, type: string) => (await storage.listMemory(ghii(name), { prefix: 'notif.' }))
  .map(r => r.value as Note).filter(v => v.type === type);
/** The one notice of this type that the person got: it is there, and it has its link. */
const only = async (name: string, type: string): Promise<string> => {
  const got = await heard(name, type);
  expect(got).toHaveLength(1);
  expect(got[0].link).toContain('/v1/profile');
  return JSON.stringify(got[0]);
};

// alice leads the project and carol is in it; bob leads the unit above, which also takes its work.
beforeEach(async () => {
  config = { ...loadConfig().config, approvedClients: false };
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  for (const n of ['alice', 'bob', 'carol']) await account(n);
  project = await makeTeam('alice', 'Harbour project');
  unit = await makeTeam('bob', 'Software unit');
  await join(project, 'alice', 'carol');
  await askUnit(deps, as('alice'), project, { to: unit });
  await answerTeam(deps, as('bob'), unit, project, { accept: true });
  terms = (await setIntake(deps, as('bob'), unit, { on: true, takes: 'Projects', terms: ['The scope is written'] })).intake!.terms;
});

const LIMITED: [string, PermissionInput][] = [
  ['no AI', { allow: 'none' }], ['a local model only', { allow: 'local' }], ['one named program', { allow: 'named', programs: ['copilot'] }],
];

describe('the week in the team', () => {
  it.each(LIMITED)('counts a decision and does not name it: %s', async (_name, input) => {
    await write(project, 'alice', { kind: 'decision', title: 'Buy the Kvarn crane', decision: 'Buy the Kvarn crane' });
    await rule('alice', project, input);
    await runTeamWeeklyReports(storage, config);
    const told = await only('alice', 'team_weekly');
    expect(told).toContain('1 decisions');
    expect(told).not.toMatch(/Kvarn/);
  });

  it('usage: a rule that lets every AI in, and a rule of another workspace, leave the name there', async () => {
    await write(project, 'alice', { kind: 'decision', title: 'Buy the Kvarn crane', decision: 'Buy the Kvarn crane' });
    await rule('alice', project, { allow: 'approved' });
    await rule('alice', project, { allow: 'none', ws: await wsOf(project, 'shared') });
    await runTeamWeeklyReports(storage, config);
    expect(await only('alice', 'team_weekly')).toMatch(/Kvarn/);
  });

  it('does not name it under "approved" on a server that takes in only its approved programs', async () => {
    await write(project, 'alice', { kind: 'decision', title: 'Buy the Kvarn crane', decision: 'Buy the Kvarn crane' });
    await rule('alice', project, { allow: 'approved' });
    await runTeamWeeklyReports(storage, { ...config, approvedClients: true, approvedClientList: ['copilot'] });
    expect(await only('alice', 'team_weekly')).not.toMatch(/Kvarn/);
  });
});

describe('a decision the unit marks for its teams', () => {
  it('is not named when the unit\'s rule is limited, and the lead still hears of it', async () => {
    const decision = await write(unit, 'bob', { kind: 'decision', title: 'Only Kvarn cranes', decision: 'Only Kvarn cranes' });
    await rule('bob', unit, { allow: 'local' });
    await markForTeams(deps, as('bob'), unit, { decision, on: true });
    expect(await only('alice', 'team_unit_decision')).not.toMatch(/Kvarn/);
  });
});

describe('a blocker the unit takes and answers', () => {
  const taken = async () => {
    const item = await write(project, 'carol', { kind: 'blocker', title: 'The Kvarn crane is broken', owner: 'carol' });
    await takeBlocker(deps, as('bob'), unit, { team: project, item });
    await takeBlocker(deps, as('bob'), unit, { team: project, item, answer: 'Pekka repairs it on Friday' });
  };

  it('names neither the blocker nor the answer when the team\'s rule is limited', async () => {
    await rule('alice', project, { allow: 'none' });
    await taken();
    expect(await only('carol', 'team_blocker_taken')).not.toMatch(/Kvarn/);
    expect(await only('carol', 'team_blocker_answered')).not.toMatch(/Kvarn|Pekka/);
  });

  it('names the blocker and leaves out the answer when only the unit\'s rule is limited', async () => {
    await rule('bob', unit, { allow: 'none' });
    await taken();
    const told = await only('carol', 'team_blocker_answered');
    expect(told).toMatch(/Kvarn/);
    expect(told).not.toMatch(/Pekka/);
  });

  it('usage: with no rule both are there', async () => {
    await taken();
    expect(await only('carol', 'team_blocker_taken')).toMatch(/Kvarn/);
    expect(await only('carol', 'team_blocker_answered')).toMatch(/Kvarn.*Pekka/);
  });
});

describe('work that goes between two teams', () => {
  const send = async (title: string) => (await sendWork(deps, as('carol'), project, {
    to: unit, title, text: 'Agreed.', checks: terms.map(t => ({ term: t.id, state: 'met', basis: 'The offer' })),
  })).id;
  const round = async () => {
    const [a, b] = [await send('Kvarn delivery'), await send('Kvarn survey')];
    await returnWork(deps, as('bob'), unit, b, { reason: 'Who is Pekka?' });
    await takeWork(deps, as('bob'), unit, a, {});
    await finishWork(deps, as('bob'), unit, a, { answer: 'Pekka delivered it' });
  };

  it('is told without its title, reason and answer when the sending team\'s rule is limited', async () => {
    await rule('alice', project, { allow: 'local' });
    await round();
    const sent = await heard('bob', 'team_work_sent');
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent)).not.toMatch(/Kvarn/);
    for (const type of ['team_work_returned', 'team_work_taken', 'team_work_done']) expect(await only('carol', type)).not.toMatch(/Kvarn|Pekka/);
  });

  it('is named, and the reason and the answer are left out, when only the receiving team\'s rule is limited', async () => {
    await rule('bob', unit, { allow: 'none' });
    await round();
    expect(JSON.stringify(await heard('bob', 'team_work_sent'))).toMatch(/Kvarn/);
    for (const type of ['team_work_returned', 'team_work_done']) {
      const told = await only('carol', type);
      expect(told).toMatch(/Kvarn/);
      expect(told).not.toMatch(/Pekka/);
    }
  });

  it('work given to a member of the receiving team follows the receiving team\'s rule', async () => {
    await account('dave');
    await join(unit, 'bob', 'dave');
    await rule('bob', unit, { allow: 'none' });
    await takeWork(deps, as('bob'), unit, await send('Kvarn delivery'), { who: 'dave' });
    expect(await only('dave', 'team_work_given')).not.toMatch(/Kvarn/);
  });

  it.each([['no team', ''], ['the sending team', 'alice'], ['the receiving team', 'bob']])('work finished with no answer says there is none, when %s limits its AI', async (_name, who) => {
    if (who) await rule(who, who === 'alice' ? project : unit, { allow: 'none' });
    const id = await send('Kvarn delivery');
    await takeWork(deps, as('bob'), unit, id, {});
    await finishWork(deps, as('bob'), unit, id, {});
    const [told] = await heard('carol', 'team_work_done');
    expect(told.body).toBe('Software unit: -');
  });

  it('usage: with no rule the title, the reason and the answer are there', async () => {
    await round();
    expect(JSON.stringify(await heard('bob', 'team_work_sent'))).toMatch(/Kvarn/);
    expect(await only('carol', 'team_work_returned')).toMatch(/Pekka/);
    expect(await only('carol', 'team_work_done')).toMatch(/Pekka/);
  });
});
