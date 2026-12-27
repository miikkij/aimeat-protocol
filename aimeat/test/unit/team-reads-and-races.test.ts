/**
 * @file test/unit/team-reads-and-races.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a team's reads and acts give to a caller who may not read the material, what an act
 *   does with a record its caller may not read, and one matter sent to two teams at the same moment.
 * @usage pnpm exec vitest run test/unit/team-reads-and-races.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { agentSessionCaller, callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { teamSetupForCaller } from '../../src/services/team/for-caller.js';
import { proposeToTeam } from '../../src/services/team/proposals.js';
import { readTeamRecord } from '../../src/services/team-record/record.js';
import { buildTeamPrompt } from '../../src/services/team/prompt.js';
import { grantsOf } from '../../src/services/team/internal/setup.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { canReadWorkspace } from '../../src/services/access-guard.js';
import { sendStartMessages } from '../../src/services/team/start-message.js';
import { setPermission } from '../../src/services/ai-permission/service.js';
import { returnWork, sendWork, setIntake, withdrawWork } from '../../src/services/team/handovers.js';
import { listTeamsOf } from '../../src/services/team/status.js';
import { readHandovers } from '../../src/services/team/handover-view.js';
import { askUnit, answerTeam } from '../../src/services/team/unit-links.js';
import { takeBlocker } from '../../src/services/team/unit-acts.js';
import { readUnitView } from '../../src/services/team/unit-view.js';

let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };
let sales = '';
let delivery = '';
let checks: { term: string; state: string; basis: string }[] = [];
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
/** `withWorkspaces` false: a member of the organism whom nobody gave a role in its workspaces. */
async function join(org: string, inviter: string, name: string, withWorkspaces = true): Promise<void> {
  const [organism, record] = [(await storage.getOrganism(org))!, (await readTeamRecord(storage, org))!];
  await addOrganismMember(storage, config, { organism, inviterGhii: inviter, inviteeRaw: name, role: 'member', workspaces: withWorkspaces ? grantsOf(record) : [] });
}
async function makeTeam(lead: string, name: string): Promise<string> {
  const made = await teamSetupForCaller(deps, as(lead), { dry_run: false, teams: [{ name, language: 'en' }] });
  if (!made.ok) throw new Error(made.message);
  return made.teams[0].organism_id!;
}
const matter = async (who: string, org: string, kind: string, title: string) =>
  (await proposeToTeam(deps, as(who), org, [{ kind, title, detail: 'The price is 1000 euros' }], true)).written[0].record;

// alice leads sales, carol is its member; bob leads delivery, which takes work in.
beforeEach(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  for (const n of ['alice', 'bob', 'carol', 'dave', 'erin']) await account(n);
  sales = await makeTeam('alice', 'Sales');
  delivery = await makeTeam('bob', 'Delivery');
  await join(sales, 'alice', 'carol');
  const terms = (await setIntake(deps, as('bob'), delivery, { on: true, takes: 'x', terms: ['The scope is written'] })).intake!.terms;
  checks = terms.map(t => ({ term: t.id, state: 'met', basis: 'The offer' }));
});

describe('a member who may not read the workspace', () => {
  it('gets no matter of it from the handovers read', async () => {
    await join(sales, 'alice', 'erin', false);
    await matter('alice', sales, 'open', 'Harbour price');
    const shared = (await readTeamRecord(storage, sales))!.workspaces.shared;
    const org = (await storage.getOrganism(sales))!;
    // The node's one workspace read rule says no, and the team's prompt follows it.
    expect(await canReadWorkspace(storage, config, org, ghii('erin'), 'erin', ghii('erin'), shared)).toBe(false);
    const prompt = await buildTeamPrompt(deps, as('erin'), sales);
    expect(prompt.ok ? prompt.prompt : '').not.toContain('Harbour price');
    expect((await readHandovers(deps, as('erin'), sales)).sendable).toEqual([]);
  });
});

describe('an AI the permission keeps out', () => {
  const rule = (org: string, lead: string) => setPermission(deps, as(lead), org, { allow: 'named', programs: ['copilot'], given_by: 'Erin Buyer' });

  it('a dry run of the start message gives it no matter of the team', async () => {
    await matter('alice', sales, 'open', 'Harbour price');
    await rule(sales, 'alice');
    expect((await readHandovers(deps, ai('alice'), sales)).sendable).toEqual([]);
    const said = await sendStartMessages(deps, ai('alice'), sales, { dryRun: true }).then(r => JSON.stringify(r.people), (e: { code?: string }) => String(e.code));
    expect(said.includes('The price is 1000 euros')).toBe(false);
  });

  it('withdrawing through it leaves the matter open in its own team, or on its way', async () => {
    const item = await matter('alice', sales, 'open', 'Harbour price');
    const sent = await sendWork(deps, as('alice'), sales, { to: delivery, item, checks });
    await rule(sales, 'alice');
    const r = await withdrawWork(deps, ai('alice'), sales, sent.id).then(() => 'withdrawn', (e: { code: string }) => e.code);
    const view = await readHandovers(deps, as('alice'), sales);
    expect({ r, onItsWay: view.outgoing.map(o => o.id), open: view.sendable.map(s => s.id) })
      .toEqual(r === 'withdrawn' ? { r, onItsWay: [], open: [item] } : { r, onItsWay: [sent.id], open: [] });
  });

  it('a matter it writes under the title of one it may not read leaves that one as it was', async () => {
    const item = await matter('alice', sales, 'open', 'Harbour price');
    await rule(sales, 'alice');
    await proposeToTeam(deps, ai('alice'), sales, [{ kind: 'open', title: 'Harbour price', detail: 'Written over' }], true).catch(() => null);
    const kept = (await readHandovers(deps, as('alice'), sales)).sendable.find(s => s.id === item);
    expect(kept?.text).toContain('The price is 1000 euros');
  });

  it('it does not take a blocker somebody in the unit has already', async () => {
    await join(delivery, 'bob', 'dave');
    await askUnit(deps, as('alice'), sales, { to: delivery });
    await answerTeam(deps, as('bob'), delivery, sales, { accept: true });
    const item = await matter('alice', sales, 'blocker', 'No crane');
    await takeBlocker(deps, as('bob'), delivery, { team: sales, item, who: 'dave', note: 'Dave calls the port' });
    // The same call by the lead in person leaves it with dave.
    expect((await takeBlocker(deps, as('bob'), delivery, { team: sales, item })).who).toBe('dave');
    await rule(delivery, 'bob');
    await takeBlocker(deps, ai('bob'), delivery, { team: sales, item }).catch(() => null);
    expect((await readUnitView(deps, as('bob'), delivery)).teams![0].blockers[0].taken?.who).toBe('dave');
  });
});

describe('an agent the organism does not admit', () => {
  it('finds no team, while its owner does', async () => {
    await storage.updateOrganism(sales, { agentAccess: 'listed' } as never);
    const code = (p: Promise<unknown>) => p.then(() => 'answered', (e: { code?: string }) => e.code);
    for (const read of [readHandovers, readUnitView]) {
      expect(await code(read(deps, ai('alice'), sales))).toBe('NOT_FOUND');
      expect(await code(read(deps, as('alice'), sales))).toBe('answered');
    }
    expect(await code(proposeToTeam(deps, ai('alice'), sales, [{ kind: 'open', title: 'x' }], false))).toBe('NOT_FOUND');
    expect(await listTeamsOf(storage, 'alice', 50, ai('alice').principal)).toEqual([]);
    expect((await listTeamsOf(storage, 'alice', 50, as('alice').principal)).map(t => t.organism.id)).toEqual([sales]);
  });
});

describe('two at the same moment', () => {
  it('a work taken back while it is sent again is in one place', async () => {
    const item = await matter('alice', sales, 'open', 'Harbour price');
    const sent = await sendWork(deps, as('alice'), sales, { to: delivery, item, checks });
    await returnWork(deps, as('bob'), delivery, sent.id, { reason: 'The scope is not written' });
    await Promise.allSettled([withdrawWork(deps, as('alice'), sales, sent.id), sendWork(deps, as('carol'), sales, { id: sent.id, checks })]);
    const view = await readHandovers(deps, as('alice'), sales);
    expect(view.outgoing.length + view.sendable.length).toBe(1);
    expect((await readTeamRecord(storage, sales))!.moving).toBeUndefined();
  });

  it('one matter sent to two teams goes to one of them, and the other sender is told', async () => {
    const third = await makeTeam('dave', 'Service');
    const terms = (await setIntake(deps, as('dave'), third, { on: true, terms: ['A contact'] })).intake!.terms;
    const item = await matter('alice', sales, 'open', 'Harbour price');
    const all = await Promise.allSettled([
      sendWork(deps, as('alice'), sales, { to: delivery, item, checks }),
      sendWork(deps, as('carol'), sales, { to: third, item, checks: terms.map(t => ({ term: t.id, state: 'met', basis: 'x' })) }),
    ]);
    const titles = [...(await readHandovers(deps, as('bob'), delivery)).incoming, ...(await readHandovers(deps, as('dave'), third)).incoming].map(r => r.title);
    expect({ sent: all.filter(r => r.status === 'fulfilled').length, titles }).toEqual({ sent: 1, titles: ['Harbour price'] });
  });
});
