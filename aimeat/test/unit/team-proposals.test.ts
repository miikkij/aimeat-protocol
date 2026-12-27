/**
 * @file test/unit/team-proposals.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a member's AI proposes to their team (services/team/proposals.ts), on an in-memory
 *   node with a team made by the real setup: who sees a proposal, what a yes writes, what is left out and
 *   why, the direct mode, two answers at once, and what a deleted team takes with it.
 * @usage pnpm exec vitest run test/unit/team-proposals.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { agentSessionCaller, callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { teamSetupForCaller, teamStatusForCaller } from '../../src/services/team/for-caller.js';
import { acceptProposals, answeringProposal, dismissProposals, proposalsWaiting, proposeToTeam, readProposals, setProposalMode } from '../../src/services/team/proposals.js';
import { teamMatters } from '../../src/services/team/internal/matters-read.js';
import { readTeamRecord } from '../../src/services/team-record/record.js';
import { grantsOf } from '../../src/services/team/internal/setup.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { deleteOrganismRecords } from '../../src/services/organism/lifecycle.js';

let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };
let team = '';
const person = (name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, config.nodeId, storage);
const ai = (name: string, scopes = ['organism:read', 'organism:write', 'memory:read', 'memory:write']): CallerContext =>
  agentSessionCaller(`claude#${name}@${config.nodeId}`, name, scopes, config.nodeId, storage);

async function account(name: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
  await storage.createGHII({ username: name, nodeId: config.nodeId, ghii: `${name}@${config.nodeId}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, locale: 'en', createdAt: now, updatedAt: now });
}
async function join(name: string): Promise<void> {
  const [organism, record] = [(await storage.getOrganism(team))!, (await readTeamRecord(storage, team))!];
  await addOrganismMember(storage, config, { organism, inviterGhii: 'alice', inviteeRaw: name, role: 'member', workspaces: grantsOf(record) });
}
/** What the team holds, read by alice in person. */
async function held() {
  const t = (await readTeamRecord(storage, team))!;
  const m = await teamMatters(deps, readerFor(deps, person('alice').auth), { sub: `alice@${config.nodeId}`, ownerName: 'alice', accessorGaii: `alice@${config.nodeId}` }, team, t.workspaces);
  return { decisions: m.decisions.map(r => r.value), items: m.items.map(r => r.value), waiting: m.waiting.map(r => r.value) };
}

beforeEach(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  for (const n of ['alice', 'bob', 'carol']) await account(n);
  const made = await teamSetupForCaller(deps, person('alice'), { dry_run: false, teams: [{ name: 'Sales', language: 'en' }] });
  if (!made.ok) throw new Error(made.message);
  expect(made.teams[0].problems).toEqual([]);
  team = made.teams[0].organism_id!;
  await join('bob');
});

describe('a proposal waits for its owner alone', () => {
  it('is in the owner\'s list and in nobody else\'s, and the team holds nothing yet', async () => {
    const r = await proposeToTeam(deps, ai('bob'), team, [{ kind: 'decision', title: 'Maintenance is priced monthly', detail: 'Customers asked for it', source: 'the call on Tuesday' }], false);
    expect(r.proposed.map(p => [p.kind, p.title, p.by])).toEqual([['decision', 'Maintenance is priced monthly', 'claude']]);
    expect(r.written).toEqual([]);
    expect((await readProposals(deps, person('bob'), team)).proposals).toHaveLength(1);
    expect((await readProposals(deps, person('alice'), team)).proposals).toEqual([]);
    expect((await held()).decisions).toEqual([]);
    expect(await proposalsWaiting(deps, person('bob'))).toMatchObject([{ organism_id: team, team: 'Sales', count: 1, first: 'Maintenance is priced monthly' }]);
    expect(await proposalsWaiting(deps, person('alice'))).toEqual([]);
  });

  it('a yes writes the four kinds into the team\'s own spaces, in the words the person chose', async () => {
    const r = await proposeToTeam(deps, ai('bob'), team, [
      { kind: 'decision', title: 'Maintenance is priced monthly', detail: 'Customers asked for it' },
      { kind: 'open', title: 'Two references are missing' },
      { kind: 'task', title: 'Write the tender', who: `alice@${config.nodeId}` },
      { kind: 'waiting', title: 'Approve the tender', who: 'alice' },
    ], false);
    const [decision, ...rest] = r.proposed.map(p => p.id);
    const one = await acceptProposals(deps, person('bob'), team, { ids: [decision], title: 'Maintenance costs a monthly fee' });
    expect(one.written).toHaveLength(1);
    expect((await acceptProposals(deps, ai('bob'), team, { ids: [...rest, 'tp_none'] })).not_found).toEqual(['tp_none']);
    const t = await held();
    expect(t.decisions).toMatchObject([{ title: 'Maintenance costs a monthly fee', why: 'Customers asked for it', by: 'bob' }]);
    expect(t.items.map(i => [i.title, i.owner, i.status]).sort()).toEqual([['Two references are missing', undefined, 'open'], ['Write the tender', 'alice', 'open']]);
    expect(t.waiting).toMatchObject([{ title: 'Approve the tender', for: 'alice', by: 'bob', status: 'open' }]);
    expect((await readProposals(deps, person('bob'), team)).proposals).toEqual([]);
    const st = await teamStatusForCaller(deps, person('bob'), team);
    expect(st.ok && st.teams[0].week.from_work).toBe(4);
  });
});

describe('no matter comes twice', () => {
  it('leaves out what the team has, what already waits and what the owner said no to, each with its reason', async () => {
    const say = (title: string, accept = false) => proposeToTeam(deps, ai('bob'), team, [{ kind: 'open', title }], accept);
    await say('Two references are missing', true);
    expect((await say('two  references are MISSING.')).left_out).toMatchObject([{ reason: 'in_team' }]);
    const waits = await say('Book the room');
    expect((await say('Book the room')).left_out).toMatchObject([{ reason: 'already_proposed' }]);
    await dismissProposals(deps, person('bob'), team, { ids: [waits.proposed[0].id], reason: 'done already' });
    expect((await say('Book the room')).left_out).toMatchObject([{ reason: 'dismissed' }]);
    // The owner's own yes counts over the earlier no.
    expect((await say('Book the room', true)).written).toHaveLength(1);
  });

  it('names a record that nearly says the same, and lets the person decide', async () => {
    await proposeToTeam(deps, ai('bob'), team, [{ kind: 'decision', title: 'Maintenance is priced monthly for every customer' }], true);
    const r = await proposeToTeam(deps, ai('bob'), team, [{ kind: 'decision', title: 'Maintenance is priced monthly for each customer' }], false);
    expect(r.proposed[0].like?.title).toBe('Maintenance is priced monthly for every customer');
  });

  it('leaves out a matter of somebody who is not in the team', async () => {
    const r = await proposeToTeam(deps, ai('bob'), team, [{ kind: 'task', title: 'Write the tender', who: 'carol' }], true);
    expect(r).toMatchObject({ written: [], left_out: [{ reason: 'no_such_member' }] });
  });
});

describe('who may', () => {
  it('somebody outside the team gets the answer of no team at all', async () => {
    for (const run of [
      () => readProposals(deps, person('carol'), team), () => proposeToTeam(deps, ai('carol'), team, [{ kind: 'open', title: 'x y z' }], true),
      () => setProposalMode(deps, person('carol'), team, true),
    ]) expect(await answeringProposal<unknown>(run)).toMatchObject({ ok: false, status: 404 });
  });

  it('the direct mode is the owner\'s own choice for their own proposals', async () => {
    await setProposalMode(deps, person('bob'), team, true);
    expect((await proposeToTeam(deps, ai('bob'), team, [{ kind: 'open', title: 'Order the badges' }], false)).written).toHaveLength(1);
    expect((await proposeToTeam(deps, ai('alice'), team, [{ kind: 'open', title: 'Order the lunch' }], false)).written).toEqual([]);
    await setProposalMode(deps, person('bob'), team, false);
    expect((await proposeToTeam(deps, ai('bob'), team, [{ kind: 'open', title: 'Order the chairs' }], false)).written).toEqual([]);
  });
});

describe('two at once, and the end', () => {
  it('two proposals at the same moment both stay', async () => {
    await Promise.all(['Order the badges', 'Order the lunch', 'Order the chairs'].map(title => proposeToTeam(deps, ai('bob'), team, [{ kind: 'open', title }], false)));
    expect((await readProposals(deps, person('bob'), team)).proposals).toHaveLength(3);
  });

  it('a yes pressed twice makes one record', async () => {
    const id = (await proposeToTeam(deps, ai('bob'), team, [{ kind: 'open', title: 'Order the badges' }], false)).proposed[0].id;
    await Promise.allSettled([acceptProposals(deps, person('bob'), team, { ids: [id] }), acceptProposals(deps, ai('bob'), team, { ids: [id] })]);
    expect((await held()).items).toHaveLength(1);
  });

  it('a deleted team takes every member\'s proposals with it', async () => {
    await proposeToTeam(deps, ai('bob'), team, [{ kind: 'open', title: 'Order the badges' }], false);
    const left = async () => (await storage.listAllMemory({ prefix: 'team-', archived: 'include' })).items.map(r => r.key);
    expect(await left()).toContain(`team-proposals.${team}`);
    await deleteOrganismRecords(storage, config.nodeId, team);
    expect(await left()).toEqual([]);
  });
});
