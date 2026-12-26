/**
 * @file test/unit/team-workplace-gate.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent's move out of a team whose approval gate is on (services/team/workplace-gate.ts)
 *   waits for a lead, and the lead's yes makes it.
 *
 *   Usage: the person in person moves the agent at once; so does an agent within the same team, in no
 *   team, in a team without the gate, and when its owner is no longer in the team.
 *   Attack: naming another place and clearing the place both wait; the same ask files one approval; the
 *   approval names no place outside the team.
 *   Edge: the owner chose another place, or removed the agent, before the lead said yes.
 * @usage cd aimeat && pnpm exec vitest run test/unit/team-workplace-gate.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 80, 80-7).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { readWorkplace } from '../../src/services/agent/ties.js';
import type { WorkplaceCaller } from '../../src/services/agent/workplace.js';
import { teamAgentGate } from '../../src/services/team/action-gate.js';
import { withdrawDepartedApprovals } from '../../src/services/team/departed-approvals.js';
import { readTeamRecord, teamRecordKey } from '../../src/services/team/record.js';
import { applyApprovedWorkplace, moveWorkplace } from '../../src/services/team/workplace-gate.js';
import { makeTeamWorld, type TeamWorld } from '../helpers/team-world.js';

let w: TeamWorld;
let team = '';
let other = '';
let otherWs = '';
let decisions = '';

const agentOf = (name: string) => `claude#${w.ghii(name)}`;
const who = (by: 'person' | 'agent'): WorkplaceCaller => ({
  principal: by === 'agent' ? agentOf('bob') : w.ghii('bob'), ownerName: 'bob', roles: [by === 'agent' ? 'agent' : 'owner'], scopes: ['agent:write'],
});
const out = (by: 'person' | 'agent' = 'agent') => moveWorkplace(w.deps, who(by), 'claude', { organismId: other, workspaceId: otherWs });
const clear = (by: 'person' | 'agent' = 'agent') => moveWorkplace(w.deps, who(by), 'claude', null);
const place = async () => (await readWorkplace(w.storage, w.ghii('bob'), 'claude'))?.organismId ?? null;
const waiting = async () => (await w.storage.listPendingApprovals(team)).filter(a => a.action === 'team:workplace');
const REQUIRED = { ok: false, status: 403, code: 'TEAM_APPROVAL_REQUIRED' };

beforeEach(async () => {
  w = await makeTeamWorld();
  team = await w.team('alice', 'Sales');
  await w.join(team, 'alice', 'bob');
  other = await w.team('bob', 'Garden club');
  otherWs = (await readTeamRecord(w.storage, other))!.workspaces.shared;
  decisions = (await readTeamRecord(w.storage, team))!.workspaces.decisions;
  await w.worksFor('bob', team);
});

describe('an agent\'s move out of a team with the approval gate on', () => {
  it.each([['to another place', out], ['back to its own memory', clear]] as const)('%s waits, is filed once, and happens on the lead\'s yes', async (_how, ask) => {
    const first = await ask();
    expect(first).toMatchObject({ ...REQUIRED, details: { status: 'pending', organism_id: team } });
    expect(await ask()).toMatchObject(REQUIRED);
    const [approval, ...more] = await waiting();
    expect(more).toEqual([]);
    expect(approval).toMatchObject({ status: 'pending', actor: agentOf('bob'), approverRole: 'owner' });
    expect(await place()).toBe(team);
    // Still held: a send of the agent waits for a lead of this team.
    expect((await teamAgentGate(w.deps, agentOf('bob'), 'send', { to: 'x' }, 'send something'))?.code).toBe('TEAM_APPROVAL_REQUIRED');
    // Every member reads an approval, so it does not say where the agent goes.
    expect(JSON.stringify(approval)).not.toContain(other);

    expect(await applyApprovedWorkplace(w.deps, approval)).toMatchObject({ ok: true });
    expect(await place()).toBe(ask === out ? other : null);
  });

  it('is not filed when the write itself would refuse it', async () => {
    expect(await moveWorkplace(w.deps, who('agent'), 'claude', { organismId: other, workspaceId: 'ws-none' })).toMatchObject({ ok: false, status: 404 });
    expect(await moveWorkplace(w.deps, who('agent'), 'nobody', null)).toMatchObject({ ok: false, code: 'AGENT_NOT_FOUND' });
    expect(await waiting()).toEqual([]);
  });

  it('two different moves are two approvals, and the first yes ends the other', async () => {
    await out();
    await clear();
    const asks = await waiting();
    expect(asks).toHaveLength(2);
    expect(await applyApprovedWorkplace(w.deps, asks[0])).toMatchObject({ ok: true });
    const now = await place();
    expect(now).not.toBe(team);
    // The agent works elsewhere now, so the second yes changes nothing.
    expect(await applyApprovedWorkplace(w.deps, asks[1])).toMatchObject({ ok: false, status: 409, code: 'WORKPLACE_CHANGED' });
    expect(await place()).toBe(now);
  });

  it('changes nothing after the owner chose another place, or removed the agent that asked', async () => {
    await out();
    const [approval] = await waiting();
    expect(await moveWorkplace(w.deps, who('person'), 'claude', { organismId: team, workspaceId: decisions })).toMatchObject({ ok: true });
    expect(await applyApprovedWorkplace(w.deps, approval)).toMatchObject({ ok: false, code: 'WORKPLACE_CHANGED' });
    expect(await place()).toBe(team);

    // Asked again, the same approval waits with the new place, and the agent is gone at the yes.
    expect(await out()).toMatchObject({ ...REQUIRED, details: { approval_id: approval.id } });
    await w.storage.deleteAgent(agentOf('bob'));
    expect(await applyApprovedWorkplace(w.deps, approval)).toMatchObject({ ok: false });
    expect(await place()).toBe(team);
  });

  it('is withdrawn when the owner leaves the team', async () => {
    await out();
    expect(await withdrawDepartedApprovals(w.storage, team, 'bob')).toBe(1);
    expect((await waiting()).map(a => a.status)).toEqual(['rejected']);
  });
});

describe('use kept: what never waits', () => {
  it.each([['moves', out], ['clears', clear]] as const)('the person in person %s it at once', async (_how, ask) => {
    expect(await ask('person')).toMatchObject({ ok: true });
    expect(await place()).toBe(ask === out ? other : null);
    expect(await waiting()).toEqual([]);
  });

  it('a place in the same team', async () => {
    expect(await moveWorkplace(w.deps, who('agent'), 'claude', { organismId: team, workspaceId: decisions })).toMatchObject({ ok: true, workplace: { workspaceId: decisions } });
    expect(await waiting()).toEqual([]);
  });

  it('an agent that works for no team, or for one whose gate is off', async () => {
    expect(await clear('person')).toMatchObject({ ok: true });
    expect(await moveWorkplace(w.deps, who('agent'), 'claude', { organismId: team, workspaceId: decisions })).toMatchObject({ ok: true });
    const rec = (await w.storage.getMemory(w.ghii('alice'), teamRecordKey(team)))!;
    await w.storage.setMemory({ ...rec, value: { ...(rec.value as Record<string, unknown>), approvalGate: false }, version: rec.version + 1 });
    expect(await out()).toMatchObject({ ok: true });
    expect(await place()).toBe(other);
    expect(await waiting()).toEqual([]);
  });

  it('a workplace in a team the owner is no longer in', async () => {
    await w.storage.deleteMembership((await w.storage.getMembership(team, 'bob'))!.id);
    expect(await out()).toMatchObject({ ok: true });
    expect(await waiting()).toEqual([]);
  });
});
