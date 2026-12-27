/**
 * @file test/unit/team-unit-answer-table.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a team has answered to a decision of its unit, over every order of four things: the
 *   lead's yes or no, whether the unit then words the decision anew, a copy a member shares before or after
 *   the answer, and what a member does to the lead's record (services/team/unit-view.ts decisionAnswer).
 * @usage pnpm exec vitest run test/unit/team-unit-answer-table.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (secaudit-80b).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readTeamRecord } from '../../src/services/team-record/record.js';
import { shareTeamDecision } from '../../src/services/team/share-decision.js';
import { answerDecision, markForTeams } from '../../src/services/team/unit-acts.js';
import { answerTeam, askUnit } from '../../src/services/team/unit-links.js';
import { readUnitView } from '../../src/services/team/unit-view.js';
import { makeTeamWorld, type TeamWorld } from '../helpers/team-world.js';

const NO = 'The customer has its own template';
let w: TeamWorld;
let project = '';
let unit = '';
const pause = () => new Promise(r => setTimeout(r, 3));

/** alice leads the project, carol is its member; bob leads the unit; dave is a member of both. */
beforeEach(async () => {
  w = await makeTeamWorld();
  project = await w.team('alice', 'Harbour project');
  unit = await w.team('bob', 'Software unit');
  await w.join(project, 'alice', 'carol');
  await w.join(project, 'alice', 'dave');
  await w.join(unit, 'bob', 'dave');
  await askUnit(w.deps, w.as('alice'), project, { to: unit });
  await answerTeam(w.deps, w.as('bob'), unit, project, { accept: true });
});

const word = (id: string, why: string) => w.byHand(unit, 'bob', 'decisions', { id, title: `Decision ${id}`, decision: `Decision ${id}`, why, date: '2026-12-26' });
const decide = async (id: string) => { await word(id, 'Customers compare them'); await markForTeams(w.deps, w.as('bob'), unit, { decision: id, on: true }); };
const share = async (id: string, withdraw = false, who = 'dave') => {
  await pause();
  const r = await shareTeamDecision(w.deps, w.as(who), { organismId: unit, decisionId: id, to: [project], withdraw, dryRun: false });
  expect(r.ok && r.targets[0].result).toBe(withdraw ? 'withdraw' : 'share');
};
const say = async (id: string, adopt: boolean) => {
  await pause();
  return (await answerDecision(w.deps, w.as('alice'), project, { decision: id, adopt, ...(adopt ? {} : { reason: NO }) })).record;
};
const from = (id: string) => ({ organism_id: unit, team: 'Software unit', decision_id: id });
const edit = (who: string, id: string, record: string, value: Record<string, unknown>) =>
  w.byHand(project, who, 'decisions', { id: record, title: 'Edited', decision: 'Edited', from: from(id), ...value });
/** The answer as the unit's lead reads it, by decision. */
const answers = async () => Object.fromEntries((await readUnitView(w.deps, w.as('bob'), unit)).for_teams!.map(d => [d.id, d.teams[0].state]));
const answer = async (id: string) => (await readUnitView(w.deps, w.as('bob'), unit)).for_teams!.find(d => d.id === id)!.teams[0];

const COPIES = ['none', 'before', 'after', 'both'] as const;
const EDITS = ['none', 'reason', 'reversed'] as const;

describe('a team\'s answer, whatever happens around it', () => {
  it.each([true, false])('the lead said yes: %s', async adopt => {
    const expected: Record<string, string> = {};
    for (const reworded of [false, true]) for (const copy of COPIES) for (const edited of EDITS) {
      const id = `copy-${copy}-edit-${edited}${reworded ? '-reworded' : ''}`;
      await decide(id);
      if (copy === 'before' || copy === 'both') await share(id);
      const record = await say(id, adopt);
      if (reworded) await word(id, 'Customers compare them side by side');
      if (copy === 'after' || copy === 'both') await share(id);
      if (edited !== 'none') {
        // What the record says after the member: `reversed` turns a yes into a no, and a no into a yes.
        const saysNo = (edited === 'reversed') === adopt;
        await edit('carol', id, record, { why: 'Other words', ...(saysNo ? { status: 'not_adopted' } : {}) });
      }
      // A yes stands while its record says yes, whoever words it. A no stands only in the lead's own words.
      if (adopt) expected[id] = edited === 'reversed' ? 'open' : 'adopted';
      else expected[id] = edited === 'none' ? 'not_adopted' : 'open';
    }
    expect(Object.keys(expected)).toHaveLength(24);
    expect(await answers()).toEqual(expected);
  }, 60_000);
});

describe('the lead\'s latest answer', () => {
  beforeEach(() => decide('d1'));

  it('an earlier yes does not come back when a member changes the words of the no', async () => {
    await say('d1', true);
    const record = await say('d1', false);
    expect(await answer('d1')).toMatchObject({ state: 'not_adopted', reason: NO });
    await edit('carol', 'd1', record, { why: `${NO}.`, status: 'not_adopted' });
    expect(await answer('d1')).toMatchObject({ state: 'open', reason: '' });
    // The lead is asked again, and the same words are a new answer.
    await say('d1', false);
    expect(await answer('d1')).toMatchObject({ state: 'not_adopted', reason: NO });
  });

  it('nor when the member takes the decision\'s name out of the record', async () => {
    await say('d1', true);
    const record = await say('d1', false);
    await edit('carol', 'd1', record, { why: 'Other words', from: { organism_id: project, team: 'Other', decision_id: 'other' } });
    expect(await answer('d1')).toMatchObject({ state: 'open' });
  });

  it('a yes after a no counts, and an earlier no does not come back when a copy is shared', async () => {
    await say('d1', false);
    await say('d1', true);
    await share('d1');
    expect(await answer('d1')).toMatchObject({ state: 'adopted' });
  });

  it('the lead may correct their own no, and another lead\'s record written by hand later counts', async () => {
    const record = await say('d1', false);
    await edit('alice', 'd1', record, { why: 'The customer has a template', status: 'not_adopted' });
    expect(await answer('d1')).toMatchObject({ state: 'not_adopted', reason: 'The customer has a template' });
    await pause();
    await edit('alice', 'd1', 'by-hand', {});
    expect(await answer('d1')).toMatchObject({ state: 'adopted' });
  });

  it('a member who withdraws a copy does not take the lead\'s yes away; the lead does', async () => {
    await say('d1', true);
    await share('d1');
    await share('d1', true);
    expect(await answer('d1')).toMatchObject({ state: 'adopted' });
    await w.join(unit, 'bob', 'alice');
    await share('d1', true, 'alice');
    expect(await answer('d1')).toMatchObject({ state: 'open' });
  });

  it('the team record keeps one answer for each decision', async () => {
    for (const adopt of [true, false, true, false]) await say('d1', adopt);
    expect((await readTeamRecord(w.storage, project))!.unitAnswers).toHaveLength(1);
    expect(await answer('d1')).toMatchObject({ state: 'not_adopted' });
  });
});
