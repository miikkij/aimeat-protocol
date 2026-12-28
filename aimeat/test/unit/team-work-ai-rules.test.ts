/**
 * @file test/unit/team-work-ai-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI rules, the workspace roles and the permission to use AI in the work one team sends to
 *   another (services/team/handovers.ts, handover-view.ts): an approved sending by an agent goes on the
 *   same call, a return and the team's intake meet the same rules as taking work, and an AI that a team's
 *   permission bars does not get that team's reason for a return.
 * @usage cd aimeat && pnpm exec vitest run test/unit/team-work-ai-rules.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { agentSessionCaller, callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { teamSetupForCaller } from '../../src/services/team/for-caller.js';
import { grantsOf } from '../../src/services/team/internal/setup.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { readTeamRecord } from '../../src/services/team-record/record.js';
import { setOrganismAgentPolicy } from '../../src/services/place/agent-policy-set.js';
import { setPermission } from '../../src/services/ai-permission/service.js';
import { returnWork, sendWork, setIntake, takeWork, withdrawWork } from '../../src/services/team/handovers.js';
import { readHandover, readHandovers } from '../../src/services/team/handover-view.js';

let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };
let sales = '', delivery = '';
let terms: { id: string; text: string }[] = [];
const ghii = (n: string) => `${n}@${config.nodeId}`;
const as = (name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, config.nodeId, storage);
const SCOPES = ['organism:read', 'organism:write', 'memory:read', 'memory:write', 'messages:send', 'messages:send-as-owner'];
const ai = (owner: string): CallerContext => agentSessionCaller(`claude#${ghii(owner)}`, owner, SCOPES, config.nodeId, storage);

async function account(name: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
  await storage.createGHII({ username: name, nodeId: config.nodeId, ghii: ghii(name), displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, locale: 'en', createdAt: now, updatedAt: now });
  await storage.createAgent({ name: 'claude', owner: name, gaii: `claude#${ghii(name)}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now, mcpClient: 'claude-code' } as never);
  await storage.updateAgent(`claude#${ghii(name)}`, { mcpClient: 'claude-code' } as never);
}
async function makeTeam(lead: string, name: string): Promise<string> {
  const made = await teamSetupForCaller(deps, as(lead), { dry_run: false, teams: [{ name, language: 'en' }] });
  if (!made.ok) throw new Error(made.message);
  return made.teams[0].organism_id!;
}
async function join(org: string, inviter: string, name: string, role: 'contributor' | 'viewer' = 'contributor'): Promise<void> {
  const [organism, record] = [(await storage.getOrganism(org))!, (await readTeamRecord(storage, org))!];
  const workspaces = grantsOf(record).map(g => (role === 'viewer' ? { ...g, role } : g));
  await addOrganismMember(storage, config, { organism, inviterGhii: inviter, inviteeRaw: name, role: 'member', workspaces: workspaces as never });
}
const send = (who: CallerContext, extra: Record<string, unknown> = {}) => sendWork(deps, who, sales, {
  to: delivery, title: 'Harbour delivery', text: 'Agreed on two phases.', checks: terms.map(t => ({ term: t.id, state: 'met', basis: 'The signed offer' })), ...extra,
});
const refused = (code: string) => expect.objectContaining({ status: 403, code });
const asked = async (org: string) => (await storage.listPendingApprovals(org)).filter(a => a.status === 'pending');
const approve = async (org: string) => {
  for (const a of await asked(org)) await storage.updatePendingApproval(a.id, { status: 'approved', decidedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
};
const level = async (org: string, lead: string, to: 'L1' | 'L3') => { expect((await setOrganismAgentPolicy(deps, org, { principal: ghii(lead), owner: lead, roles: ['owner'] }, { level: to })).ok).toBe(true); };
const incoming = async () => (await readHandovers(deps, as('bob'), delivery)).incoming;

// alice leads sales; bob leads delivery, dave is its member.
beforeEach(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  for (const n of ['alice', 'bob', 'dave', 'erin']) await account(n);
  sales = await makeTeam('alice', 'Sales');
  delivery = await makeTeam('bob', 'Delivery');
  await join(delivery, 'bob', 'dave');
  terms = (await setIntake(deps, as('bob'), delivery, { on: true, takes: 'Sold projects', terms: ['The scope is written'] })).intake!.terms;
});

describe('new work an agent sends where every act of an AI waits', () => {
  it('goes on the same call after one approval', async () => {
    await level(sales, 'alice', 'L1');
    await expect(send(ai('alice'))).rejects.toEqual(refused('AGENT_APPROVAL_REQUIRED'));
    await expect(send(ai('alice'))).rejects.toEqual(refused('AGENT_APPROVAL_REQUIRED'));
    expect(await asked(sales)).toHaveLength(1);
    expect(await incoming()).toEqual([]);
    await approve(sales);
    const sent = await send(ai('alice'));
    expect(sent.id).toMatch(/^ho[0-9a-f]{18}$/);
    expect(await incoming()).toMatchObject([{ id: sent.id, state: 'sent', title: 'Harbour delivery' }]);
    expect(await storage.listPendingApprovals(sales)).toHaveLength(1);
  });

  it('usage: the same work sent twice is two works, one after the other and at the same moment, and also after the first was taken back', async () => {
    const [a, b] = [await send(as('alice')), await send(as('alice'))];
    expect(a.id).not.toBe(b.id);
    const both = await Promise.all([send(as('alice')), send(as('alice'))]);
    expect(new Set([a.id, b.id, ...both.map(x => x.id)]).size).toBe(4);
    expect(await incoming()).toHaveLength(4);
    await withdrawWork(deps, as('alice'), sales, a.id);
    const again = await send(as('alice'));
    expect([a.id, b.id]).not.toContain(again.id);
    expect((await readHandovers(deps, as('alice'), sales)).sendable.map(s => s.title)).toEqual(['Harbour delivery']);
  });
});

describe('returning work', () => {
  it('a member with the viewer role does not return it, in person or through an agent', async () => {
    await join(delivery, 'bob', 'erin', 'viewer');
    const { id } = await send(as('alice'));
    for (const who of [as('erin'), ai('erin')]) await expect(returnWork(deps, who, delivery, id, { reason: 'Who do we call?' })).rejects.toEqual(refused('CONSENT_REQUIRED'));
    expect(await incoming()).toMatchObject([{ id, state: 'sent', returned: 0 }]);
  });

  it('an agent\'s return waits where every act of an AI waits, and an approval to take the work does not pass it', async () => {
    const { id } = await send(as('alice'));
    await level(delivery, 'bob', 'L1');
    await expect(takeWork(deps, ai('dave'), delivery, id, {})).rejects.toEqual(refused('AGENT_APPROVAL_REQUIRED'));
    await approve(delivery);
    const back = () => returnWork(deps, ai('dave'), delivery, id, { reason: 'Who do we call?' });
    await expect(back()).rejects.toEqual(refused('AGENT_APPROVAL_REQUIRED'));
    expect(await incoming()).toMatchObject([{ id, state: 'sent' }]);
    expect(await asked(delivery)).toHaveLength(1);
    await approve(delivery);
    // Another reason is another ask.
    await expect(returnWork(deps, ai('dave'), delivery, id, { reason: 'Not ours' })).rejects.toEqual(refused('AGENT_APPROVAL_REQUIRED'));
    expect(await back()).toMatchObject({ id, returned: true });
    expect(await incoming()).toMatchObject([{ id, state: 'returned' }]);
  });

  it('usage: a member, a lead and an agent of a member return work, also at level L3', async () => {
    await level(delivery, 'bob', 'L3');
    for (const who of [as('dave'), as('bob'), ai('dave')]) {
      const { id } = await send(as('alice'));
      expect(await returnWork(deps, who, delivery, id, { reason: 'Who do we call?' })).toMatchObject({ returned: true });
    }
    expect(await asked(delivery)).toEqual([]);
  });
});

describe('what a team takes in', () => {
  const change = (who: CallerContext) => setIntake(deps, who, delivery, { on: true, terms: ['The dates are agreed'] });
  const now = async () => (await readTeamRecord(storage, delivery))!.intake!.terms.map(t => t.text);

  it('an agent\'s change waits where a change of structure waits, and runs after the approval', async () => {
    await level(delivery, 'bob', 'L1');
    await expect(change(ai('bob'))).rejects.toEqual(refused('AGENT_APPROVAL_REQUIRED'));
    await expect(setIntake(deps, ai('bob'), delivery, { on: false })).rejects.toEqual(refused('AGENT_APPROVAL_REQUIRED'));
    expect(await now()).toEqual(['The scope is written']);
    await approve(delivery);
    await change(ai('bob'));
    expect(await now()).toEqual(['The dates are agreed']);
  });

  it('a call that cannot be done files no approval', async () => {
    await level(delivery, 'bob', 'L1');
    await expect(setIntake(deps, ai('bob'), delivery, { on: true, terms: [] })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(await asked(delivery)).toEqual([]);
  });

  it('usage: a lead changes it at L1, and a lead\'s agent at L3 and without a level', async () => {
    await change(ai('bob'));
    expect(await now()).toEqual(['The dates are agreed']);
    await level(delivery, 'bob', 'L3');
    await setIntake(deps, ai('bob'), delivery, { on: true, takes: 'Ships' });
    await level(delivery, 'bob', 'L1');
    await setIntake(deps, as('bob'), delivery, { on: true, takes: 'Boats' });
    expect((await readTeamRecord(storage, delivery))!.intake).toMatchObject({ takes: 'Boats' });
    expect(await asked(delivery)).toEqual([]);
  });
});

describe('the reason of a return, and the permission of the team that wrote it', () => {
  const back = async () => {
    const { id } = await send(as('alice'));
    await returnWork(deps, as('bob'), delivery, id, { reason: 'Our crane is broken', checks: [{ term: terms[0].id, state: 'missing', basis: 'The port has no plan' }] });
    return id;
  };
  const read = async (who: CallerContext, org: string, id: string) => {
    const list = await readHandovers(deps, who, org);
    return JSON.stringify([[...list.outgoing, ...list.incoming], await readHandover(deps, who, org, id)]);
  };

  it('an AI the permission bars gets neither the reason nor what the answers rest on, in both teams, and hears where they are', async () => {
    const id = await back();
    await setPermission(deps, as('bob'), delivery, { allow: 'none', given_by: 'Erin Buyer' });
    for (const [who, org] of [['alice', sales], ['bob', delivery]]) {
      const got = await read(ai(who), org, id);
      expect(got).not.toMatch(/crane|no plan/);
      expect(got).toContain('reason_withheld');
      expect(got).toContain(`org=${org}#team-handovers`);
      expect(await read(as(who), org, id)).toMatch(/crane.*no plan/);
    }
    // What the AI still gets of a work of its own team: the title, the state and the terms found missing.
    expect(await readHandover(deps, ai('alice'), sales, id)).toMatchObject({ title: 'Harbour delivery', state: 'returned', text: 'Agreed on two phases.', returns: [{ reason: '', checks: [{ text: 'The scope is written', state: 'missing', basis: '' }] }] });
  });

  it('usage: an AI reads it where nothing is written down, and where its program is allowed', async () => {
    const id = await back();
    expect(await read(ai('alice'), sales, id)).toMatch(/crane.*no plan/);
    await setPermission(deps, as('bob'), delivery, { allow: 'named', programs: ['claude'], given_by: 'Erin Buyer' });
    const got = await read(ai('alice'), sales, id);
    expect(got).toMatch(/crane.*no plan/);
    expect(got).not.toContain('reason_withheld');
  });
});
