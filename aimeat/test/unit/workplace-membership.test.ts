/**
 * @file test/unit/workplace-membership.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent's workplace counts only while its owner is an active member of the organism it
 *   names (security review portion 62: F-014e33a57b, CA2). On real storage, with a team the real setup
 *   made and the real leave and removal: after the owner left or was removed, their agent's send and
 *   payment wait for nobody and file nothing in the old team, and GET /v1/agents/:name/directives no
 *   longer gives the organism's and the workspace's rules. The usage cases: while the owner is a member
 *   the same send and payment wait for a lead and the rules are given; the stored workplace stays, so a
 *   person who joins again finds their agent working there; a workspace the owner may not read keeps
 *   its rules to itself and the organism's rules are still given. What waited for a lead when the membership
 *   ended is withdrawn without what it asked; a decided approval and another member's stay as they are.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workplace-membership.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 62).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const quiet: unknown = new Proxy({}, { get: () => () => quiet });
  return { ...real, logger: quiet };
});

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { agentDirectivesRouter } from '../../src/routes/agent-directives.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { teamSetupForCaller } from '../../src/services/team/for-caller.js';
import { grantsOf } from '../../src/services/team/internal/setup.js';
import { readTeamRecord, teamRecordKey, type TeamRecord } from '../../src/services/team-record/record.js';
import { teamAgentGate } from '../../src/services/team-record/action-gate.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { leaveOrganism } from '../../src/services/organism/lifecycle.js';
import { removeOrganismMember } from '../../src/services/organism/member-remove.js';
import { leaveOrganismsOf } from '../../src/services/owner/internal/erasure-organisms.js';
import { setWorkplace } from '../../src/services/agent/workplace.js';
import { readWorkplace } from '../../src/services/agent/ties.js';

let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };
let team = '';
let record: TeamRecord;
let server: http.Server | undefined;
let base = '';
const ghii = (name: string) => `${name}@${config.nodeId}`;
const agentOf = (name: string) => `claude#${ghii(name)}`;
const now = () => new Date().toISOString();

const grantsFor = () => grantsOf(record);
const join = async (name: string, workspaces = grantsFor()) => addOrganismMember(storage, config, {
  organism: (await storage.getOrganism(team))!, inviterGhii: 'alice', inviteeRaw: name, role: 'member', workspaces,
});
const worksFor = (name: string, workspaceId: string) => setWorkplace(deps,
  { principal: ghii(name), ownerName: name, roles: ['owner'], scopes: [] }, 'claude', { organismId: team, workspaceId });
const act = (name: string, kind: 'send' | 'pay') => teamAgentGate(deps, agentOf(name), kind, { to: ghii('dave'), n: kind }, `${kind} something`);
const approvals = async () => (await storage.listPendingApprovals(team)).length;

/** Put a rule and, for the organism policy, a level on the organism's manifest or a workspace's. */
async function rules(key: string, text: string, level?: string): Promise<void> {
  const { items } = await storage.listAllMemory({ prefix: key, limit: 20 });
  const old = items.find(r => r.key === key);
  const value = { ...(old?.value as Record<string, unknown> | undefined), policy: { agentRules: [text], ...(level ? { agentAutonomy: level } : {}) } };
  await storage.setMemory({
    ...(old ?? { key, ownerGaii: ghii('alice'), visibility: 'organism', tags: [], ttlHours: null, createdAt: now() }),
    value, version: (old?.version ?? 0) + 1, updatedAt: now(),
  } as never);
}

async function directives(name: string): Promise<string[]> {
  const res = await fetch(`${base}/v1/agents/claude/directives`, { headers: { 'x-as': name } });
  expect(res.status).toBe(200);
  const body = await res.json() as { data: { rules: Array<{ description: string }> } };
  return body.data.rules.map(r => r.description);
}

beforeEach(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  for (const n of ['alice', 'bob', 'dave']) {
    await storage.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: now() });
    await storage.createGHII({ username: n, nodeId: config.nodeId, ghii: ghii(n), displayName: n, ownerName: n, verificationLevel: 0, totpEnabled: false, locale: 'en', createdAt: now(), updatedAt: now() });
    await storage.createAgent({ name: 'claude', owner: n, gaii: agentOf(n), publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: now(), lastSeen: now() } as never);
  }
  const made = await teamSetupForCaller(deps, callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, config.nodeId, storage),
    { dry_run: false, teams: [{ name: 'Sales', language: 'en' }] });
  if (!made.ok) throw new Error(made.message);
  team = made.teams[0].organism_id!;
  record = (await readTeamRecord(storage, team))!;
  await join('bob');
  expect((await worksFor('bob', record.workspaces.shared)).ok).toBe(true);

  const app = express();
  app.use((req, _res, next) => {
    const who = String(req.headers['x-as']);
    req.auth = { sub: `claude#${ghii(who)}`, owner: who, roles: ['agent'], scopes: [] } as never;
    next();
  });
  app.use(agentDirectivesRouter(config, storage));
  server = http.createServer(app);
  await new Promise<void>(r => server!.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => { await new Promise<void>(r => (server ? server.close(() => r()) : r())); });

/** The two ways a membership ends without the person's agent being touched. */
const departures: Array<[string, () => Promise<unknown>]> = [
  ['bob leaves', async () => leaveOrganism(deps, (await storage.getOrganism(team))!, 'bob')],
  ['a lead removes bob', async () => removeOrganismMember(storage, config, { organism: (await storage.getOrganism(team))!, callerOwner: 'alice', targetRaw: 'bob' })],
  ['a lead bans bob', async () => removeOrganismMember(storage, config, { organism: (await storage.getOrganism(team))!, callerOwner: 'alice', targetRaw: 'bob', ban: true })],
];

describe('an agent\'s send and payment wait for the team only while its owner is in the team', () => {
  it('usage: while bob is a member, both wait for a lead and are filed once', async () => {
    expect((await act('bob', 'send'))?.code).toBe('TEAM_APPROVAL_REQUIRED');
    expect((await act('bob', 'pay'))?.code).toBe('TEAM_APPROVAL_REQUIRED');
    expect(await approvals()).toBe(2);
    // An approved one runs, as before.
    const send = (await storage.listPendingApprovals(team)).find(a => a.action === 'team:send')!;
    await storage.updatePendingApproval(send.id, { status: 'approved', decidedAt: now(), updatedAt: now() }, { status: 'pending' });
    expect(await act('bob', 'send')).toBeNull();
  });

  it.each(departures)('after %s, neither waits and the old team gets no new approval', async (_how, depart) => {
    expect((await act('bob', 'send'))?.code).toBe('TEAM_APPROVAL_REQUIRED');
    await depart();
    expect(await storage.getMembership(team, 'bob').then(m => m?.status ?? 'none')).not.toBe('active');
    expect(await act('bob', 'send')).toBeNull();
    expect(await act('bob', 'pay')).toBeNull();
    // The one filed while he was a member waits for nobody any more; nothing is added.
    expect((await storage.listPendingApprovals(team)).map(a => [a.action, a.status])).toEqual([['team:send', 'rejected']]);
  });

  it('the same with the team gate off and an organism policy that holds a send', async () => {
    const { items } = await storage.listAllMemory({ prefix: teamRecordKey(team), limit: 5 });
    for (const r of items) await storage.setMemory({ ...r, value: { ...(r.value as object), approvalGate: false }, version: r.version + 1 } as never);
    await rules(`organism.${team}.meta.manifest`, 'Write in plain words.', 'L1');
    expect((await act('bob', 'send'))?.code).toBe('AGENT_APPROVAL_REQUIRED');
    await leaveOrganism(deps, (await storage.getOrganism(team))!, 'bob');
    expect(await act('bob', 'send')).toBeNull();
    // What waited by the organism's policy for the same send is withdrawn like the team's.
    expect((await storage.listPendingApprovals(team)).map(a => a.status)).toEqual(['rejected']);
  });

  it.each(departures)('after %s, what waited for a lead is withdrawn, and no lead reads what it asked', async (_how, depart) => {
    await join('dave');
    expect((await worksFor('dave', record.workspaces.shared)).ok).toBe(true);
    await act('bob', 'pay');
    const [paid] = await storage.listPendingApprovals(team);
    await storage.updatePendingApproval(paid.id, { status: 'approved', decidedBy: 'alice', decidedAt: now(), updatedAt: now() }, { status: 'pending' });
    const decided = await storage.getPendingApproval(paid.id);
    await act('dave', 'send');
    const daves = (await storage.listPendingApprovals(team)).find(a => a.actor === agentOf('dave'))!;
    await act('bob', 'send');
    const waiting = (await storage.listPendingApprovals(team)).find(a => a.actor === agentOf('bob') && a.status === 'pending')!;
    // Bob's delete in the team's workspace is about the team's own record: it stays.
    await storage.createPendingApproval({ ...waiting, id: 'bob-delete', action: 'team:delete' });

    await depart();
    const now1 = (await storage.getPendingApproval(waiting.id))!;
    expect(now1).toMatchObject({ status: 'rejected', decidedBy: 'system', resolutionNote: "withdrawn: the agent's owner is no longer a member" });
    expect(JSON.stringify(now1)).not.toContain('send something');
    expect(await storage.getPendingApproval(paid.id)).toEqual(decided);
    expect(await storage.getPendingApproval(daves.id)).toEqual(daves);
    expect((await storage.getPendingApproval('bob-delete'))?.status).toBe('pending');
  });

  it('usage: bob joins again the same day: the same send is asked anew, and is not told back as declined', async () => {
    await act('bob', 'send');
    await leaveOrganism(deps, (await storage.getOrganism(team))!, 'bob');
    await join('bob');
    expect((await act('bob', 'send'))?.code).toBe('TEAM_APPROVAL_REQUIRED');
    expect((await storage.listPendingApprovals(team, { status: 'pending' })).map(a => a.prompt)).toEqual(['send something']);
  });

  it('an erased account leaves no request waiting for the team', async () => {
    await act('bob', 'send');
    await leaveOrganismsOf(storage, 'bob', ghii('bob'));
    const [left] = await storage.listPendingApprovals(team);
    expect(left.status).toBe('rejected');
    expect(JSON.stringify(left)).not.toContain('send something');
  });

  it('usage: the choice stays stored, and the send waits again when bob joins again', async () => {
    await leaveOrganism(deps, (await storage.getOrganism(team))!, 'bob');
    expect(await act('bob', 'send')).toBeNull();
    expect((await readWorkplace(storage, ghii('bob'), 'claude'))?.organismId).toBe(team);
    await join('bob');
    expect((await act('bob', 'send'))?.code).toBe('TEAM_APPROVAL_REQUIRED');
  });
});

describe('the directives give a place\'s rules to a member\'s agent only', () => {
  const orgRule = 'Name the customer in every note.';
  const wsRule = 'Figures only from the ledger.';
  beforeEach(async () => {
    await rules(`organism.${team}.meta.manifest`, orgRule);
    await rules(`organism.${team}.w.${record.workspaces.shared}.meta.manifest`, wsRule);
  });

  it('usage: a member\'s agent gets the organism\'s and the workspace\'s rules', async () => {
    expect(await directives('bob')).toEqual(expect.arrayContaining([orgRule, wsRule]));
  });

  it.each(departures)('after %s, the agent gets neither, also when they change later', async (_how, depart) => {
    await depart();
    await rules(`organism.${team}.meta.manifest`, 'A rule written after bob was gone.');
    const got = await directives('bob');
    expect(got).not.toContain('A rule written after bob was gone.');
    expect(got).not.toContain(wsRule);
    // The node's own rules are still there.
    expect(got.some(t => t.startsWith('Say how content was made.'))).toBe(true);
  });

  it('a member who may not read the workspace gets the organism\'s rules and not the workspace\'s', async () => {
    await join('dave', []);
    expect((await worksFor('dave', record.workspaces.shared)).ok).toBe(true);
    const got = await directives('dave');
    expect(got).toContain(orgRule);
    expect(got).not.toContain(wsRule);
  });
});
