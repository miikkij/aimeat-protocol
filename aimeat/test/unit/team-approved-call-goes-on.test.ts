/**
 * @file test/unit/team-approved-call-goes-on.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a team's AI rules hold an agent's writes for a person, the same call goes on after one
 *   approval, also when the record gets an id of its own beside an earlier one: a changed answer to a unit's
 *   decision, a withdrawn share, and a yes to a matter whose record is withheld from the caller. Each act
 *   keeps a record of its own, and two callers never write over each other.
 *   team-paste-approval.test.ts and team-work-ai-rules.test.ts have the pasted answer and the sent work.
 * @usage cd aimeat && pnpm exec vitest run test/unit/team-approved-call-goes-on.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 88).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { CallerContext } from '../../src/services/caller-context.js';
import { memoryTarget, setLabel, type LabelActor } from '../../src/services/classification/labels.js';
import { writePolicy } from '../../src/services/classification/policy-admin.js';
import { addOrganismOwner } from '../../src/services/organism/ownership.js';
import { setOrganismAgentPolicy } from '../../src/services/place/agent-policy-set.js';
import { proposeToTeam } from '../../src/services/team/proposals.js';
import { shareTeamDecision } from '../../src/services/team/share-decision.js';
import { answerDecision, markForTeams } from '../../src/services/team/unit-acts.js';
import { answerTeam, askUnit } from '../../src/services/team/unit-links.js';
import { readTeamRecord } from '../../src/services/team-record/record.js';
import { makeTeamWorld, type TeamWorld } from '../helpers/team-world.js';

let w: TeamWorld;
const pause = () => new Promise(r => setTimeout(r, 5));
const codeOf = (run: Promise<unknown>) => run.then(() => 'done', (e: { code?: string }) => e.code);

async function level(org: string, lead: string): Promise<void> {
  const c = w.as(lead);
  expect((await setOrganismAgentPolicy(w.deps, org, { principal: c.principal, owner: c.owner, roles: [...c.roles] }, { level: 'L1' })).ok).toBe(true);
}
/** Approves what waits in the organism and says how many that were. */
async function approve(org: string, by: string): Promise<number> {
  const waiting = (await w.storage.listPendingApprovals(org)).filter(a => a.status === 'pending');
  const at = new Date().toISOString();
  for (const a of waiting) await w.storage.updatePendingApproval(a.id, { status: 'approved', decidedBy: w.ghii(by), decidedAt: at, updatedAt: at });
  return waiting.length;
}
const asked = async (org: string) => (await w.storage.listPendingApprovals(org)).length;
/** The drafts of a team's decisions or open matters: id → value. */
async function records(org: string, place: 'decisions' | 'shared' = 'decisions'): Promise<Map<string, Record<string, unknown>>> {
  const prefix = `organism.${org}.w.${(await readTeamRecord(w.storage, org))!.workspaces[place]}.shared.${place === 'decisions' ? 'decisions' : 'items'}.`;
  const { items } = await w.storage.listAllMemory({ prefix, limit: 500, excludeVersionRows: true });
  return new Map(items.filter(r => r.key.endsWith('.draft')).map(r => [r.key.slice(prefix.length, -'.draft'.length), r.value as Record<string, unknown>]));
}

describe('a changed answer to the unit\'s decision', () => {
  let project = '', unit = '', decision = '';
  const say = (c: CallerContext, adopt: boolean, reason?: string) => answerDecision(w.deps, c, project, { decision, adopt, ...(reason ? { reason } : {}) });

  /** alice and carol lead the project, bob leads its unit. */
  beforeEach(async () => {
    w = await makeTeamWorld();
    project = await w.team('alice', 'Harbour project');
    unit = await w.team('bob', 'Software unit');
    await w.join(project, 'alice', 'carol');
    await addOrganismOwner(w.storage, w.config, (await w.storage.getOrganism(project))!, 'carol');
    [decision] = await w.matters(unit, 'bob', [{ kind: 'decision', title: 'One report template', detail: 'Customers compare them' }]);
    await askUnit(w.deps, w.as('alice'), project, { to: unit });
    await answerTeam(w.deps, w.as('bob'), unit, project, { accept: true });
    await markForTeams(w.deps, w.as('bob'), unit, { decision, on: true });
  });

  it('goes on after one approval when an agent gives it, as a record beside the earlier one', async () => {
    const first = await say(w.as('alice'), false, 'The customer has its own');
    await level(project, 'alice');
    expect(await codeOf(say(w.ai('alice'), false, 'The customer wants its own'))).toBe('AGENT_APPROVAL_REQUIRED');
    expect(await approve(project, 'alice')).toBe(1);
    const second = await say(w.ai('alice'), false, 'The customer wants its own');
    expect(second.record).not.toBe(first.record);
    expect(await asked(project)).toBe(1);
    const now = await records(project);
    expect([now.get(first.record)!.why, now.get(second.record)!.why]).toEqual(['The customer has its own', 'The customer wants its own']);
    // Other words are another answer, which waits again.
    expect(await codeOf(say(w.ai('alice'), false, 'No'))).toBe('AGENT_APPROVAL_REQUIRED');
  });

  it('is a record of its own each time, also when an earlier answer comes back and when two leads give the same', async () => {
    const seen: string[] = [];
    for (const [who, adopt] of [['alice', true], ['alice', false], ['alice', true], ['carol', false], ['alice', true], ['alice', false], ['carol', true]] as const) {
      await pause();
      seen.push((await say(w.as(who), adopt, adopt ? undefined : 'Own template')).record);
    }
    expect(new Set(seen).size).toBe(7);
    const now = await records(project);
    expect(seen.map(id => now.get(id)?.id)).toEqual(seen);
    expect(now.get(seen[3]!)!.by).toBe('carol');
  });
});

describe('a withdrawn share', () => {
  let from = '', to = '', other = '', decision = '';
  const share = (c: CallerContext, withdraw: boolean, teams = [to]) => shareTeamDecision(w.deps, c, { organismId: from, decisionId: decision, to: teams, withdraw, dryRun: false });
  const results = async (run: ReturnType<typeof share>) => { const r = await run; return r.ok ? r.targets.map(t => t.result) : [r.code]; };
  const withdrawals = async (org = to) => [...(await records(org)).values()].filter(v => v.status === 'withdrawn');

  /** bob is in all three teams; carol is in the first two. */
  beforeEach(async () => {
    w = await makeTeamWorld();
    from = await w.team('alice', 'Sales');
    to = await w.team('dave', 'Delivery');
    other = await w.team('erin', 'Support');
    for (const [org, lead] of [[from, 'alice'], [to, 'dave'], [other, 'erin']] as const) await w.join(org, lead, 'bob');
    for (const [org, lead] of [[from, 'alice'], [to, 'dave']] as const) await w.join(org, lead, 'carol');
    [decision] = await w.matters(from, 'alice', [{ kind: 'decision', title: 'Prices go up in May' }]);
  });

  it('goes on after one approval when an agent withdraws it', async () => {
    await share(w.as('bob'), false);
    await level(to, 'dave');
    expect(await results(share(w.ai('bob'), true))).toEqual(['refused']);
    expect(await approve(to, 'dave')).toBe(1);
    expect(await results(share(w.ai('bob'), true))).toEqual(['withdraw']);
    expect(await withdrawals()).toHaveLength(1);
    expect(await asked(to)).toBe(1);
  });

  it('of two teams that decide at different times is asked once in each', async () => {
    await share(w.as('bob'), false, [to, other]);
    await level(to, 'dave');
    await level(other, 'erin');
    const both = () => results(share(w.ai('bob'), true, [to, other]));
    expect(await both()).toEqual(['refused', 'refused']);
    await approve(to, 'dave');
    expect(await both()).toEqual(['withdraw', 'refused']);
    // The first team's approval has been used up when the other team's comes.
    const used = (await w.storage.listPendingApprovals(to))[0]!;
    await w.storage.updatePendingApproval(used.id, { arguments: { ...used.arguments, used_at: new Date(Date.now() - 3_600_000).toISOString() }, updatedAt: new Date().toISOString() });
    await approve(other, 'erin');
    expect(await both()).toEqual(['withdraw', 'withdraw']);
    expect([await asked(to), await asked(other)]).toEqual([1, 1]);
    expect([(await withdrawals()).length, (await withdrawals(other)).length]).toEqual([1, 1]);
  });

  it('is its own record after a new share, for each person, and when the earlier record says something else now', async () => {
    await share(w.as('bob'), false);
    await share(w.as('bob'), true);
    await pause();
    await share(w.as('bob'), false);
    await share(w.as('bob'), true);
    expect(await withdrawals()).toHaveLength(2);
    await share(w.as('carol'), true);
    const now = await withdrawals();
    expect(now.map(v => v.by).sort()).toEqual(['bob', 'bob', 'carol']);
    // A member words carol's record anew: her next withdrawal does not write over it.
    const carols = String(now.find(v => v.by === 'carol')!.id);
    await w.byHand(to, 'dave', 'decisions', { id: carols, title: 'We keep it', decision: 'We keep it', by: 'dave' });
    await share(w.as('carol'), true);
    expect((await records(to)).get(carols)).toMatchObject({ title: 'We keep it' });
    expect((await withdrawals()).filter(v => v.by === 'carol')).toHaveLength(1);
  });

  it('keeps its own records when the decision\'s id is as long as an id may be', async () => {
    decision = 'd'.repeat(118);
    await w.byHand(from, 'alice', 'decisions', { id: decision, title: 'Long', decision: 'Long' });
    await share(w.as('bob'), false);
    await share(w.as('bob'), true);
    await share(w.as('carol'), true);
    expect(await withdrawals()).toHaveLength(2);
  });
});

describe('a yes to a matter whose record is withheld from the caller', () => {
  const ITEM = [{ kind: 'open', title: 'Order the badges', detail: 'Twenty' }];
  let team = '', hidden = '';
  const yes = (c: CallerContext) => proposeToTeam(w.deps, c, team, ITEM, true);

  /** carol's record of the matter is hidden from AI. */
  beforeEach(async () => {
    w = await makeTeamWorld({ classificationMode: 'all' });
    team = await w.team('alice', 'Sales');
    for (const n of ['bob', 'carol']) await w.join(team, 'alice', n);
    [hidden] = await w.matters(team, 'carol', ITEM);
    const lead: LabelActor = { principal: w.ghii('alice'), ownerGhii: w.ghii('alice'), ownerName: 'alice', kind: 'human' };
    await writePolicy(w.deps, lead, 'organism', team, { labels: [{ id: 'people-only', rank: 40, name: { en: 'People only' }, aiVisibility: 'hidden' }] });
    const key = `organism.${team}.w.${(await readTeamRecord(w.storage, team))!.workspaces.shared}.shared.items.${hidden}.draft`;
    await setLabel(w.deps, lead, memoryTarget(w.ghii('carol'), key), { label: 'people-only' });
  });

  it('goes on after one approval when an agent says it', async () => {
    await level(team, 'alice');
    expect(await codeOf(yes(w.ai('bob')))).toBe('AGENT_APPROVAL_REQUIRED');
    expect(await approve(team, 'alice')).toBe(1);
    const { written } = await yes(w.ai('bob'));
    expect(written).toHaveLength(1);
    expect(written[0]!.record).not.toBe(hidden);
    expect(await asked(team)).toBe(1);
  });

  it('is a record of its own for each caller, and the withheld one stays as it is', async () => {
    const [bobs, alices] = [(await yes(w.ai('bob'))).written[0]!.record, (await yes(w.ai('alice'))).written];
    const now = await records(team, 'shared');
    expect(now.get(hidden)).toMatchObject({ title: 'Order the badges' });
    expect(now.get(bobs)).toMatchObject({ title: 'Order the badges' });
    // alice's agent reads bob's record, so the matter is in the team already.
    expect(alices).toEqual([]);
    expect(now.size).toBe(2);
  });
});
