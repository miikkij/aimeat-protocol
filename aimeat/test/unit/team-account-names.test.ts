/**
 * @file test/unit/team-account-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One person, however their account name is written: in a team setup (`Bob`), and in the
 *   `for` of a matter that waits (`bob@node`, a name that is in the team no more). Also who sees an
 *   agent's held act in the list of what waits (services/team/internal/setup.ts, changes.ts, waiting.ts,
 *   start-message.ts), and which teams a decision is shared with (share-decision.ts, transfer.ts).
 * @usage pnpm exec vitest run test/unit/team-account-names.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (secaudit-80b).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { teamSetupForCaller } from '../../src/services/team/for-caller.js';
import { readTeamRecord, updateTeamRecord } from '../../src/services/team-record/record.js';
import { sendStartMessages } from '../../src/services/team/start-message.js';
import { shareTeamDecision } from '../../src/services/team/share-decision.js';
import { restoreTeamAndPeople } from '../../src/services/team/transfer.js';
import { teamWaitingFor } from '../../src/services/team/waiting.js';
import { makeTeamWorld, type TeamWorld } from '../helpers/team-world.js';

let w: TeamWorld;
let team = '';
const setup = async (change: Record<string, unknown>) => {
  const r = await teamSetupForCaller(w.deps, w.as('alice'), { dry_run: false, teams: [{ organism_id: team, ...change }] });
  if (!r.ok) throw new Error(r.message);
  return r.teams[0];
};
const until = async () => (await readTeamRecord(w.storage, team))!.until ?? {};

beforeEach(async () => {
  w = await makeTeamWorld();
  team = await w.team('alice', 'Sales');
  await w.join(team, 'alice', 'bob');
});

describe('an account name typed with capitals in a team setup', () => {
  it('is the same person: the last day is kept under the name the account has', async () => {
    await setup({ members: [{ account: 'Bob', until: '2027-03-31' }] });
    expect(await until()).toEqual({ 'account:bob': '2027-03-31' });
  });

  it('a person named so is taken out, with their last day', async () => {
    await setup({ members: [{ account: 'bob', until: '2027-03-31' }] });
    const out = await setup({ remove: ['Bob'] });
    expect(out.changes!.removed).toMatchObject([{ result: 'removed' }]);
    expect((await w.storage.getMembership(team, 'bob'))?.status).not.toBe('active');
    expect(await until()).toEqual({});
  });

  it('a last day stored earlier under another spelling follows the person too', async () => {
    await updateTeamRecord(w.storage, w.config, team, t => { t.until = { 'account:Bob': '2027-01-31' }; });
    await setup({ members: [{ account: 'bob', until: '2027-03-31' }] });
    expect(await until()).toEqual({ 'account:bob': '2027-03-31' });
    await updateTeamRecord(w.storage, w.config, team, t => { t.until = { 'account:BOB': '2027-01-31' }; });
    await setup({ remove: ['bob'] });
    expect(await until()).toEqual({});
  });
});

describe('whom a matter waits for', () => {
  const mine = async (name: string) => (await teamWaitingFor(w.deps, w.as(name))).items.map(i => i.title);

  it('a full identity and another spelling name the same person', async () => {
    await w.byHand(team, 'alice', 'waiting', { id: 'a', title: 'Approve the tender', for: w.ghii('bob') });
    await w.byHand(team, 'alice', 'waiting', { id: 'b', title: 'Sign the lease', for: 'Bob' });
    expect((await mine('bob')).sort()).toEqual(['Approve the tender', 'Sign the lease']);
    expect(await mine('alice')).toEqual([]);
    const r = await sendStartMessages(w.deps, w.as('alice'), team, { dryRun: true });
    expect(r.people.find(p => p.account === 'bob')!.example).toMatchObject({ kind: 'waiting' });
  });

  it('a matter for somebody who is not in the team waits for its leads, and for nobody else', async () => {
    await w.byHand(team, 'bob', 'waiting', { id: 'a', title: 'Approve the tender', for: 'carol' });
    expect(await mine('alice')).toEqual(['Approve the tender']);
    expect(await mine('bob')).toEqual([]);
    expect(await mine('carol')).toEqual([]);
  });
});

describe('an agent\'s held act in the list of a team', () => {
  it('waits for the agent\'s own person too, and for no other member', async () => {
    await w.join(team, 'alice', 'dave');
    const now = new Date().toISOString();
    await w.storage.createPendingApproval({
      id: 'ap-1', organismId: team, action: 'agent-policy:write', actor: `claude#${w.ghii('bob')}`, approverRole: 'admin', risk: 'medium', status: 'pending',
      prompt: 'write one record', arguments: {}, createdAt: now, updatedAt: now,
    });
    const ids = async (name: string) => (await teamWaitingFor(w.deps, w.as(name))).approvals.map(a => a.id);
    expect(await ids('bob')).toEqual(['ap-1']);
    expect(await ids('alice')).toEqual(['ap-1']);
    expect(await ids('dave')).toEqual([]);
  });
});

describe('a decision shared with another team', () => {
  let decision = '';
  const share = (to: string[], who = w.as('alice')) => shareTeamDecision(w.deps, who, { organismId: team, decisionId: decision, to, dryRun: true });
  beforeEach(async () => { [decision] = await w.matters(team, 'alice', [{ kind: 'decision', title: 'Priced monthly' }]); });

  it('a private team that the sharer does not know is answered as one that is not there', async () => {
    const hidden = await w.team('erin', 'Secret merger');
    const r = await share([hidden, 'no-such-team']);
    const answers = r.ok ? r.targets.map(t => ({ team: t.team, result: t.result, reason: t.reason })) : [];
    expect(answers[0]).toMatchObject({ team: null, result: 'refused' });
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0].reason).toContain('ask one of its members');
  });

  it('a team the sharer may know of keeps the advice to ask one of its members', async () => {
    const open = await w.team('erin', 'Support');
    await w.storage.updateOrganism(open, { visibility: 'listed' });
    const r = await share([open]);
    expect(r.ok && r.targets[0]).toMatchObject({ team: 'Support', result: 'refused' });
    expect(r.ok && r.targets[0].reason).toContain('not a member');
  });

  it('an agent that an organism does not admit shares neither from it nor into it, and its person does', async () => {
    const other = await w.team('alice', 'Delivery');
    await w.storage.updateOrganism(other, { agentAccess: 'listed' });
    const into = await share([other], w.ai('alice'));
    expect(into.ok && into.targets[0].result).toBe('refused');
    const own = await share([other]);
    expect(own.ok && own.targets[0]).toMatchObject({ result: 'share', team: 'Delivery' });
    await w.storage.updateOrganism(team, { agentAccess: 'listed' });
    expect(await share([other], w.ai('alice'))).toMatchObject({ ok: false, status: 404 });
  });
});

describe('people of a bundle brought back on the same node', () => {
  const people = () => [{ identity: w.ghii('bob'), role: 'admin', lead: true }];
  const bring = (exportedAt: unknown) => restoreTeamAndPeople(w.deps, { owner: 'alice', principal: w.ghii('alice') }, {
    orgId: team, bundle: { people: people(), exportedAt }, restored: [], options: { people: 'invite', team: false },
  });
  beforeEach(async () => { team = await w.team('alice', 'Restored'); });

  it('an account younger than the bundle is not invited by its name', async () => {
    const r = await bring(new Date(Date.now() - 86_400_000).toISOString());
    expect(r.people).toMatchObject([{ identity: w.ghii('bob'), result: 'by_address' }]);
    expect(await w.storage.getMembership(team, 'bob')).toBeNull();
  });

  it('the account that was there is, and so is one of a bundle that carries no time', async () => {
    expect((await bring(new Date(Date.now() + 1000).toISOString())).people).toMatchObject([{ result: 'invited' }]);
    team = await w.team('alice', 'Restored again');
    expect((await bring(undefined)).people).toMatchObject([{ result: 'invited' }]);
  });
});
