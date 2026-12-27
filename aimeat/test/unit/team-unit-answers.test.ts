/**
 * @file test/unit/team-unit-answers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose record is a team's answer to a decision of its unit, what the notice of a marked
 *   decision says to a lead who may not read it, and how the places of a unit are counted
 *   (services/team/unit-view.ts, unit-acts.ts, unit-links.ts).
 * @usage pnpm exec vitest run test/unit/team-unit-answers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (secaudit-80b).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { MemoryRecord } from '../../src/storage/interface.js';
import type { LabelActor } from '../../src/services/classification/labels.js';
import { memoryTarget, setLabel } from '../../src/services/classification/labels.js';
import { writePolicy } from '../../src/services/classification/policy-admin.js';
import { addOrganismOwner, removeOrganismOwner } from '../../src/services/organism/ownership.js';
import { readTeamRecord, updateTeamRecord } from '../../src/services/team-record/record.js';
import { shareTeamDecision } from '../../src/services/team/share-decision.js';
import { answerDecision, markForTeams } from '../../src/services/team/unit-acts.js';
import { answerTeam, askUnit, leaveUnit, MAX_TEAMS_IN_UNIT } from '../../src/services/team/unit-links.js';
import { readUnitView } from '../../src/services/team/unit-view.js';
import { unitWaiting } from '../../src/services/team/unit-waiting.js';
import { makeTeamWorld, type TeamWorld } from '../helpers/team-world.js';

let w: TeamWorld;
let project = '';
let unit = '';
let decision = '';
const pause = () => new Promise(r => setTimeout(r, 5));
const answer = async () => (await readUnitView(w.deps, w.as('bob'), unit)).for_teams![0].teams[0];

/** alice leads the project, carol is its member; bob leads the unit, dave is its member. */
async function world(over: Parameters<typeof makeTeamWorld>[0] = {}): Promise<void> {
  w = await makeTeamWorld(over);
  project = await w.team('alice', 'Harbour project');
  unit = await w.team('bob', 'Software unit');
  await w.join(project, 'alice', 'carol');
  await w.join(unit, 'bob', 'dave');
}
async function linked(): Promise<void> {
  [decision] = await w.matters(unit, 'bob', [{ kind: 'decision', title: 'Every test report uses the same template', detail: 'Customers compare them' }]);
  await askUnit(w.deps, w.as('alice'), project, { to: unit });
  await answerTeam(w.deps, w.as('bob'), unit, project, { accept: true });
}
const from = () => ({ organism_id: unit, team: 'Software unit', decision_id: decision });

describe('whose record is the team\'s answer', () => {
  beforeEach(async () => {
    await world();
    await linked();
    await markForTeams(w.deps, w.as('bob'), unit, { decision, on: true });
  });

  it('a no that a member wrote by hand is not the team\'s answer', async () => {
    await w.byHand(project, 'carol', 'decisions', { id: 'mine', title: 'No', decision: 'No', why: 'Written by a member', status: 'not_adopted', from: from() });
    expect(await answer()).toMatchObject({ state: 'open', reason: '' });
    expect((await readUnitView(w.deps, w.as('alice'), project)).unit!.decisions[0]).toMatchObject({ state: 'open' });
    expect(await unitWaiting(w.deps, w.as('alice'))).toMatchObject([{ needs: 'decision', count: 1 }]);
    await answerDecision(w.deps, w.as('alice'), project, { decision, adopt: true });
    expect(await answer()).toMatchObject({ state: 'adopted' });
  });

  it('a member\'s record does not change what the lead answered', async () => {
    await answerDecision(w.deps, w.as('alice'), project, { decision, adopt: true });
    await pause();
    await w.byHand(project, 'carol', 'decisions', { id: 'mine', title: 'No', decision: 'No', why: 'Written by a member', status: 'not_adopted', from: from() });
    expect(await answer()).toMatchObject({ state: 'adopted' });
    await answerDecision(w.deps, w.as('alice'), project, { decision, adopt: false, reason: 'The customer has its own template' });
    await pause();
    await w.byHand(project, 'carol', 'decisions', { id: 'mine2', title: 'Yes', decision: 'Yes', from: from() });
    expect(await answer()).toMatchObject({ state: 'not_adopted', reason: 'The customer has its own template' });
  });

  it('a lead\'s no whose words a member changed is no longer the lead\'s', async () => {
    const { record } = await answerDecision(w.deps, w.as('alice'), project, { decision, adopt: false, reason: 'The customer has its own template' });
    await w.byHand(project, 'carol', 'decisions', { id: record, title: 'No', decision: 'No', why: 'Other words', status: 'not_adopted', from: from() });
    expect(await answer()).toMatchObject({ state: 'open', reason: '' });
  });

  it('the answer stands after the lead has left the lead\'s place, and when a member publishes it', async () => {
    const { record } = await answerDecision(w.deps, w.as('alice'), project, { decision, adopt: false, reason: 'The customer has its own template' });
    const key = `organism.${project}.w.${(await readTeamRecord(w.storage, project))!.workspaces.decisions}.shared.decisions.${record}`;
    const draft = (await w.storage.listAllMemory({ prefix: key, limit: 10 })).items.find(r => r.key.endsWith('.draft'))!;
    await w.storage.setMemory({ ...draft, key: `${key}.latest`, ownerGaii: w.ghii('carol') } as MemoryRecord);
    expect(await answer()).toMatchObject({ state: 'not_adopted', reason: 'The customer has its own template' });
    await addOrganismOwner(w.storage, w.config, (await w.storage.getOrganism(project))!, 'carol');
    await removeOrganismOwner(w.storage, w.config, (await w.storage.getOrganism(project))!, 'alice');
    expect(await answer()).toMatchObject({ state: 'not_adopted', reason: 'The customer has its own template' });
  });

  it('an answer that a lead gave before the answers were kept counts, and so does a copy shared to the team', async () => {
    await w.byHand(project, 'alice', 'decisions', { id: 'before', title: 'No', decision: 'No', why: 'Said earlier', status: 'not_adopted', from: from() });
    expect(await answer()).toMatchObject({ state: 'not_adopted', reason: 'Said earlier' });
    const other = await w.team('erin', 'Web shop');
    await w.join(other, 'erin', 'dave');
    await askUnit(w.deps, w.as('erin'), other, { to: unit });
    await answerTeam(w.deps, w.as('bob'), unit, other, { accept: true });
    const teamOf = async () => (await readUnitView(w.deps, w.as('bob'), unit)).for_teams![0].teams.find(t => t.name === 'Web shop');
    expect(await teamOf()).toMatchObject({ state: 'open' });
    await shareTeamDecision(w.deps, w.as('dave'), { organismId: unit, decisionId: decision, to: [other], dryRun: false });
    expect(await teamOf()).toMatchObject({ state: 'adopted' });
    await pause();
    await shareTeamDecision(w.deps, w.as('dave'), { organismId: unit, decisionId: decision, to: [other], withdraw: true, dryRun: false });
    expect(await teamOf()).toMatchObject({ state: 'open' });
  });
});

describe('the notice of a decision marked for the teams', () => {
  it('names the decision only to a lead who may read it', async () => {
    await world({ classificationMode: 'all' });
    await linked();
    const lead: LabelActor = { principal: w.ghii('bob'), ownerGhii: w.ghii('bob'), ownerName: 'bob', kind: 'human' };
    await writePolicy(w.deps, lead, 'organism', unit, { labels: [{ id: 'lead-only', rank: 40, name: { en: 'Lead only' }, audience: { people: ['bob'] } }] });
    const key = `organism.${unit}.w.${(await readTeamRecord(w.storage, unit))!.workspaces.decisions}.shared.decisions.${decision}.draft`;
    await setLabel(w.deps, lead, memoryTarget(w.ghii('bob'), key), { label: 'lead-only' });
    await markForTeams(w.deps, w.as('bob'), unit, { decision, on: true });
    const [notice] = await w.notices('alice', 'team_unit_decision');
    expect(notice).toBeDefined();
    expect(JSON.stringify(notice)).not.toContain('template');
  });

  it('names it to the leads who may', async () => {
    await world();
    await linked();
    await markForTeams(w.deps, w.as('bob'), unit, { decision, on: true });
    expect((await w.notices('alice', 'team_unit_decision'))[0].title).toContain('Every test report uses the same template');
  });
});

describe('the places of a unit', () => {
  const entry = (n: number, state: 'asked' | 'active' | 'declined', days: number, by = 'erin') =>
    ({ organism_id: `team-${n}`, state, by, at: new Date(Date.now() - days * 86_400_000).toISOString() });
  const fill = (rows: ReturnType<typeof entry>[]) => updateTeamRecord(w.storage, w.config, unit, u => { u.parts = rows; });
  const many = (n: number, make: (i: number) => ReturnType<typeof entry>) => Array.from({ length: n }, (_, i) => make(i));
  beforeEach(() => world());

  it('refusals and the requests of one account leave room for another team', async () => {
    await fill(many(MAX_TEAMS_IN_UNIT, i => entry(i, 'declined', 1)));
    expect(await askUnit(w.deps, w.as('alice'), project, { to: unit })).toMatchObject({ state: 'asked' });
    expect(await answerTeam(w.deps, w.as('bob'), unit, project, { accept: true })).toMatchObject({ state: 'active' });
  });

  it('one account does not take every place for a request, and a refusal frees one', async () => {
    const first = await w.team('erin', 'Shop 0');
    await askUnit(w.deps, w.as('erin'), first, { to: unit });
    await updateTeamRecord(w.storage, w.config, unit, u => { u.parts = [...u.parts!, ...many(19, i => entry(i, 'asked', 1))]; });
    const next = await w.team('erin', 'Shop 1');
    await expect(askUnit(w.deps, w.as('erin'), next, { to: unit })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(await askUnit(w.deps, w.as('alice'), project, { to: unit })).toMatchObject({ state: 'asked' });
    await answerTeam(w.deps, w.as('bob'), unit, first, { accept: false, reason: 'Not ours' });
    expect(await askUnit(w.deps, w.as('erin'), next, { to: unit })).toMatchObject({ state: 'asked' });
  });

  it('a unit still holds no more teams than the maximum, and keeps the seven days after a no', async () => {
    await askUnit(w.deps, w.as('alice'), project, { to: unit });
    await updateTeamRecord(w.storage, w.config, unit, u => { u.parts = [...u.parts!, ...many(MAX_TEAMS_IN_UNIT, i => entry(i, 'active', 1))]; });
    await expect(answerTeam(w.deps, w.as('bob'), unit, project, { accept: true })).rejects.toMatchObject({ code: 'UNIT_FULL' });
    await answerTeam(w.deps, w.as('bob'), unit, project, { accept: false, reason: 'Full' });
    await expect(askUnit(w.deps, w.as('alice'), project, { to: unit })).rejects.toMatchObject({ code: 'DECLINED' });
  });

  it('of many refusals the oldest ones leave the record first', async () => {
    await askUnit(w.deps, w.as('alice'), project, { to: unit });
    await updateTeamRecord(w.storage, w.config, unit, u => { u.parts = [...u.parts!, ...many(150, i => entry(i, 'declined', i))]; });
    await answerTeam(w.deps, w.as('bob'), unit, project, { accept: false, reason: 'Not ours' });
    const parts = (await readTeamRecord(w.storage, unit))!.parts!;
    expect(parts.length).toBeLessThanOrEqual(100);
    expect(parts.map(p => p.organism_id)).toEqual(expect.arrayContaining([project, 'team-0', 'team-6']));
  });

  it('asking and leaving in a loop reaches the unit\'s leads a bounded number of times', async () => {
    for (let i = 0; i < 40; i++) { await askUnit(w.deps, w.as('alice'), project, { to: unit }); await leaveUnit(w.deps, w.as('alice'), project); }
    const n = (await w.notices('bob', 'team_unit_ask')).length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(40);
  });
});
