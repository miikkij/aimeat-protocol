/**
 * @file test/unit/ai-permission.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The permission to use AI on an organism's material (services/ai-permission/), on an
 *   in-memory node: which AI reads what under each answer, the workspace's rule in place of the
 *   organism's, the end date and its two notices, a call to a model, who may write a permission down,
 *   the prompts a person copies, the log, and what a deleted workspace, organism and account leave.
 * @usage pnpm exec vitest run test/unit/ai-permission.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { agentSessionCaller, callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { readerFor, systemReader } from '../../src/services/classification/reader.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { teamSetupForCaller, teamStatusForCaller } from '../../src/services/team/for-caller.js';
import { grantsOf } from '../../src/services/team/internal/setup.js';
import { readTeamRecord, type TeamRecord } from '../../src/services/team-record/record.js';
import { buildTeamPrompt } from '../../src/services/team/prompt.js';
import { runWeeklyStartMessages, sendStartMessages, setWeeklyStart } from '../../src/services/team/start-message.js';
import { acceptProposals, proposeToTeam, readProposals } from '../../src/services/team/proposals.js';
import { forgetPersonInTeams } from '../../src/services/team/erasure.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { deleteOrganismRecords } from '../../src/services/organism/lifecycle.js';
import { wipeWorkspaceStores } from '../../src/services/workspace/operations/delete-op.js';
import { changeAiPermission, hasEnded, readAiPermission } from '../../src/services/ai-permission-record/record.js';
import { clearPermission, readPermission, setPermission, type PermissionInput } from '../../src/services/ai-permission/service.js';
import { sweepPermissionEnds } from '../../src/services/ai-permission/ending.js';
import { requestContext, type BarredNotice } from '../../src/utils/request-context.js';

const DAY = 86_400_000;
let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };
let org = '';
let team!: TeamRecord;
const day = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const ghii = (name: string) => `${name}@${config.nodeId}`;
const gaii = (agent: string, owner: string) => `${agent}#${ghii(owner)}`;
const person = (name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, config.nodeId, storage);
const ai = (agent: string, owner: string): CallerContext => agentSessionCaller(gaii(agent, owner), owner, ['organism:read', 'organism:write', 'memory:read', 'memory:write'], config.nodeId, storage);
const set = (input: PermissionInput, who = person('alice')) => setPermission(deps, who, org, { given_by: 'Erin Buyer, Harbour Ltd', ...input });
const code = async (run: () => Promise<unknown>) => { try { await run(); return 'ok'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };

async function agent(name: string, owner: string, over: Record<string, unknown>): Promise<void> {
  const now = new Date().toISOString();
  await storage.createAgent({ name, owner, gaii: gaii(name, owner), publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now, ...over } as never);
  await storage.updateAgent(gaii(name, owner), over as never);
}
const decision = () => memoryTarget(ghii('alice'), `organism.${org}.w.${team.workspaces.decisions}.shared.decision.d1.latest`);
const item = () => memoryTarget(ghii('alice'), `organism.${org}.w.${team.workspaces.shared}.shared.item.i1.latest`);
/** What this caller is shown of a decision and an open matter, by workspace: "d", "i", "di" or "". */
const sees = async (who: CallerContext | null): Promise<string> => {
  const got = await readerFor(deps, who?.auth).show(['d', 'i'], k => (k === 'd' ? decision() : item()));
  return got.join('');
};
const notes = async (name: string) => (await storage.listAllMemory({ prefix: 'notif.', limit: 200 })).items
  .filter(r => r.ownerGaii === ghii(name)).map(r => (r.value as { type?: string }).type ?? '').filter(t => t.startsWith('ai_permission'));

// alice leads the team, bob and carol are in it, dave is not. Each has an AI program of a different kind.
beforeEach(async () => {
  config = { ...loadConfig().config, approvedClients: false, approvedClientList: [] };
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  const now = new Date().toISOString();
  for (const n of ['alice', 'bob', 'carol', 'dave']) {
    await storage.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: now });
    await storage.createGHII({ username: n, nodeId: config.nodeId, ghii: ghii(n), displayName: n, ownerName: n, verificationLevel: 0, totpEnabled: false, locale: 'en', createdAt: now, updatedAt: now });
  }
  await agent('mine', 'alice', { mcpClient: 'claude-code' });
  await agent('cop', 'bob', { mcpClient: 'copilot' });
  await agent('box', 'carol', { platform: 'ollama', runtimeSource: { llm: 'local' } });
  await agent('mute', 'bob', {});
  const made = await teamSetupForCaller(deps, person('alice'), { dry_run: false, teams: [{ name: 'Harbour project', language: 'en' }] });
  if (!made.ok) throw new Error(made.message);
  org = made.teams[0].organism_id!;
  team = (await readTeamRecord(storage, org))!;
  for (const n of ['bob', 'carol']) {
    await addOrganismMember(storage, config, { organism: (await storage.getOrganism(org))!, inviterGhii: 'alice', inviteeRaw: n, role: 'member', workspaces: grantsOf(team) });
  }
});

describe('which AI reads the material', () => {
  it('with nothing written down everybody reads as before', async () => {
    for (const who of [person('bob'), ai('mine', 'alice'), ai('cop', 'bob'), ai('mute', 'bob')]) expect(await sees(who)).toBe('di');
  });

  it('none keeps it from every AI, and a person reads on', async () => {
    await set({ allow: 'none' });
    for (const who of [ai('mine', 'alice'), ai('cop', 'bob'), ai('box', 'carol')]) expect(await sees(who)).toBe('');
    expect(await sees(person('bob'))).toBe('di');
  });

  it('named lets in the programs named and their own apps, and an AI that says no name stays out', async () => {
    await set({ allow: 'named', programs: ['Claude'] });
    expect(await sees(ai('mine', 'alice'))).toBe('di');
    expect(await sees(ai('cop', 'bob'))).toBe('');
    expect(await sees(ai('mute', 'bob'))).toBe('');
    expect(await sees(null)).toBe('');
  });

  it('local lets in a model on the own machine only', async () => {
    await set({ allow: 'local' });
    expect(await sees(ai('mine', 'alice'))).toBe('');
    expect(await sees(ai('box', 'carol'))).toBe('di');
  });

  it('approved lets in what the node takes in', async () => {
    await set({ allow: 'approved' });
    expect(await sees(ai('cop', 'bob'))).toBe('di');
    config.approvedClients = true; config.approvedClientList = ['claude-code'];
    expect(await sees(ai('mine', 'alice'))).toBe('di');
    expect(await sees(ai('cop', 'bob'))).toBe('');
  });

  it('a workspace\'s own rule decides there, in both directions', async () => {
    await set({ allow: 'none' });
    await set({ allow: 'approved', ws: team.workspaces.decisions });
    expect(await sees(ai('cop', 'bob'))).toBe('d');
    await set({ allow: 'approved' });
    await set({ allow: 'none', ws: team.workspaces.decisions });
    expect(await sees(ai('cop', 'bob'))).toBe('i');
    await clearPermission(deps, person('alice'), org, { ws: team.workspaces.decisions });
    expect(await sees(ai('cop', 'bob'))).toBe('di');
  });

  it('the organism and its workspaces keep their names for an AI that may not read them', async () => {
    await set({ allow: 'none' });
    const r = readerFor(deps, ai('cop', 'bob').auth);
    expect(await r.show([org], id => ({ kind: 'organism', scope: `organism:${id}`, key: id }))).toEqual([org]);
    const status = await teamStatusForCaller(deps, ai('cop', 'bob'), org);
    expect(status.ok && status.teams[0]).toMatchObject({ name: 'Harbour project', ai_permission: { allow: 'none' } });
  });

  it('a member\'s AI is told why and whom to ask; an outsider\'s is told nothing', async () => {
    await set({ allow: 'named', programs: ['claude'] });
    const told = async (who: CallerContext): Promise<BarredNotice[]> => {
      const ctx = { requestId: 'r', scope: { open: true } } as never as { barred?: BarredNotice[] };
      await requestContext.run(ctx as never, () => sees(who));
      return ctx.barred ?? [];
    };
    const [notice] = await told(ai('cop', 'bob'));
    expect(notice.organism_id).toBe(org);
    expect(notice.says).toContain('Erin Buyer, Harbour Ltd');
    expect(notice.says).toContain('claude');
    expect(notice.says).toContain('alice');
    await agent('out', 'dave', { mcpClient: 'copilot' });
    expect(await told(ai('out', 'dave'))).toEqual([]);
  });

  it('a copy that leaves the node is held to the same rule', async () => {
    await set({ allow: 'none' });
    const left = await readerFor(deps, ai('cop', 'bob').auth).leave([decision()], t => t, { kind: 'export', organismId: org });
    expect(left.kept).toEqual([]);
    expect((await readerFor(deps, person('bob').auth).leave([decision()], t => t, { kind: 'export', organismId: org })).kept).toHaveLength(1);
  });
});

describe('a call to a model', () => {
  const call = (model: string, who = systemReader(deps, ghii('alice'))) => who.useForAi([decision()], { capability: 'completion', model }).then(() => 'goes', () => 'refused');
  it('is held to the rule whoever asks, the node\'s own work included', async () => {
    expect(await call('openrouter:anthropic/some-model')).toBe('goes');
    await set({ allow: 'none' });
    expect(await call('local:llama')).toBe('refused');
    expect(await call('openrouter:anthropic/some-model', readerFor(deps, person('alice').auth))).toBe('refused');
    await set({ allow: 'local' });
    expect(await call('local:llama')).toBe('goes');
    expect(await call('openrouter:anthropic/some-model')).toBe('refused');
    await set({ allow: 'named', programs: ['anthropic'] });
    expect(await call('openrouter:anthropic/some-model')).toBe('goes');
    expect(await call('openrouter:other/some-model')).toBe('refused');
  });
});

describe('the end of a permission', () => {
  it('holds through its last day', () => {
    const until = '2026-12-24';
    expect(hasEnded({ until }, Date.parse('2026-12-24T23:59:59Z'))).toBe(false);
    expect(hasEnded({ until }, Date.parse('2026-12-25T00:00:00Z'))).toBe(true);
    expect(hasEnded({ until: null })).toBe(false);
  });

  it('no AI reads after it, and the managers are told once before and once after', async () => {
    await set({ allow: 'approved', until: day(20) });
    expect(await sees(ai('cop', 'bob'))).toBe('di');
    expect((await sweepPermissionEnds(storage, config)).told).toBe(0);
    const near = Date.now() + 10 * DAY;
    expect((await sweepPermissionEnds(storage, config, near)).told).toBe(1);
    expect((await sweepPermissionEnds(storage, config, near)).told).toBe(0);
    const after = Date.now() + 22 * DAY;
    const both = await Promise.all([sweepPermissionEnds(storage, config, after), sweepPermissionEnds(storage, config, after)]);
    expect(both[0].told + both[1].told).toBe(1);
    expect((await notes('alice')).sort()).toEqual(['ai_permission_ended', 'ai_permission_ending']);
    expect(await notes('bob')).toEqual([]);
    expect((await readPermission(deps, person('bob'), org, after)).rule).toMatchObject({ allow: 'none', written: 'approved', ended: true });
    await changeAiPermission(storage, org, r => { r.organism!.until = day(-1); return []; });
    expect(await sees(ai('cop', 'bob'))).toBe('');
  });

  it('a new permission with a new day is told of again', async () => {
    await set({ allow: 'approved', until: day(5) });
    expect((await sweepPermissionEnds(storage, config)).told).toBe(1);
    await set({ allow: 'approved', until: day(6) });
    expect((await sweepPermissionEnds(storage, config)).told).toBe(1);
  });
});

describe('who writes it down', () => {
  it('a manager, in person or through their agent; the agent\'s person hears of it', async () => {
    expect(await code(() => set({ allow: 'none' }, person('bob')))).toBe('MANAGERS_ONLY');
    expect(await code(() => set({ allow: 'none' }, ai('cop', 'bob')))).toBe('MANAGERS_ONLY');
    expect(await code(() => set({ allow: 'none' }, person('dave')))).toBe('NOT_FOUND');
    expect(await code(() => readPermission(deps, person('dave'), org))).toBe('NOT_FOUND');
    expect(await code(() => clearPermission(deps, person('bob'), org, {}))).toBe('MANAGERS_ONLY');
    expect((await readAiPermission(storage, org)).organism).toBeNull();
    await set({ allow: 'none' });
    expect(await notes('alice')).toEqual([]);
    const v = await set({ allow: 'approved' }, ai('mine', 'alice'));
    expect(v.rule).toMatchObject({ allow: 'approved', by: 'alice', agent: gaii('mine', 'alice') });
    expect(await notes('alice')).toEqual(['ai_permission_approved']);
    expect(v.history!.map(h => h.rule?.allow)).toEqual(['approved', 'none']);
  });

  it('refuses what does not say enough, and writes nothing', async () => {
    const bad: PermissionInput[] = [{ allow: 'all' }, { allow: 'approved', given_by: ' ' }, { allow: 'named' }, { allow: 'named', programs: [' '] },
      { allow: 'approved', until: '1.2.2027' }, { allow: 'approved', until: day(-1) }];
    for (const input of bad) expect(await code(() => set(input)), JSON.stringify(input)).toBe('INVALID_INPUT');
    expect(await code(() => set({ allow: 'none', ws: 'ws-none' }))).toBe('NOT_FOUND');
    expect((await readAiPermission(storage, org)).history).toEqual([]);
    expect(await code(() => set({ allow: 'approved', until: day(0) }))).toBe('ok');
  });

  it('two changes at the same moment both stay', async () => {
    await Promise.all([set({ allow: 'none', ws: team.workspaces.decisions }), set({ allow: 'local', ws: team.workspaces.shared }), set({ allow: 'approved' })]);
    const r = await readAiPermission(storage, org);
    expect([r.organism?.allow, r.workspaces[team.workspaces.decisions]?.allow, r.workspaces[team.workspaces.shared]?.allow]).toEqual(['approved', 'none', 'local']);
    expect(r.history).toHaveLength(3);
  });

  it('a member reads the rule and not the log; an AI reads what it may do', async () => {
    await set({ allow: 'named', programs: ['claude'] });
    const bob = await readPermission(deps, person('bob'), org);
    expect(bob).toMatchObject({ you_manage: false, rule: { allow: 'named', programs: ['claude'] }, ask: ['alice'] });
    expect([bob.programs, bob.use, bob.results, bob.history]).toEqual([undefined, undefined, undefined, undefined]);
    expect((await readPermission(deps, ai('cop', 'bob'), org)).your_ai).toMatchObject({ program: 'copilot', organism: false });
    expect((await readPermission(deps, ai('mine', 'alice'), org)).your_ai).toMatchObject({ program: 'claude-code', organism: true });
  });
});

describe('a prompt the person copies into an AI of their own', () => {
  const prompt = () => buildTeamPrompt(deps, person('bob'), org);
  it('is not made when no outside AI may have the material, and names the programs when some may', async () => {
    expect((await prompt()).ok).toBe(true);
    await set({ allow: 'local' });
    expect(await prompt()).toMatchObject({ ok: false, status: 409, code: 'AI_NOT_ALLOWED' });
    await set({ allow: 'named', programs: ['claude', 'copilot'] });
    const p = await prompt();
    expect(p.ok && p.prompt).toContain('only to these AI programs: claude, copilot');
    await set({ allow: 'named', programs: ['mistral'], ws: team.workspaces.decisions });
    expect(await prompt()).toMatchObject({ ok: false, code: 'AI_NOT_ALLOWED' });
  });

  it('the start message is held to the same', async () => {
    await set({ allow: 'none' });
    expect(await code(() => sendStartMessages(deps, person('alice'), org, { dryRun: true }))).toBe('AI_NOT_ALLOWED');
    await setWeeklyStart(deps, person('alice'), org, true);
    expect(await runWeeklyStartMessages(storage, config)).toEqual({ teams: 0, sent: 0 });
    await set({ allow: 'named', programs: ['claude'] });
    const r = await sendStartMessages(deps, person('alice'), org, { dryRun: true });
    expect(r.people[0].message!.body).toContain('only to these AI programs: claude');
  });
});

describe('the log', () => {
  it('counts by program what was read and kept back, and names no member', async () => {
    await set({ allow: 'named', programs: ['claude'] });
    await sees(ai('mine', 'alice'));
    await sees(ai('cop', 'bob'));
    const v = await readPermission(deps, person('alice'), org);
    const by = (id: string) => v.use!.filter(u => u.ai === `program:${id}`);
    expect(by('claude-code').reduce((n, u) => n + u.read, 0)).toBeGreaterThanOrEqual(2);
    expect(by('copilot').reduce((n, u) => n + u.refused, 0)).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(v.use)).not.toContain('bob');
    expect(v.programs).toEqual(expect.arrayContaining([{ id: 'claude-code', people: 1 }, { id: 'copilot', people: 1 }]));
  });

  it('says which AI\'s work a person approved, and writes no row for an AI that writes by itself', async () => {
    await set({ allow: 'approved' });
    await proposeToTeam(deps, ai('cop', 'bob'), org, [{ kind: 'decision', title: 'Priced monthly' }], false);
    const [p] = (await readProposals(deps, person('bob'), org)).proposals;
    await acceptProposals(deps, person('bob'), org, { ids: [p.id] });
    await proposeToTeam(deps, ai('mine', 'alice'), org, [{ kind: 'open', title: 'Who tests it' }], true);
    const { results } = await readPermission(deps, person('alice'), org);
    expect(results).toEqual([expect.objectContaining({ ai: 'program:copilot', ws: team.workspaces.decisions, what: 'shared.decision' })]);
    expect(results![0].by).toContain('bob');
  });
});

describe('what a delete leaves', () => {
  it('a workspace takes its rule along, the organism its record', async () => {
    await set({ allow: 'approved' });
    await set({ allow: 'none', ws: team.workspaces.decisions });
    await wipeWorkspaceStores(deps, org, team.workspaces.decisions);
    const r = await readAiPermission(storage, org);
    expect([Object.keys(r.workspaces), r.organism?.allow, r.history.some(h => h.ws)]).toEqual([[], 'approved', false]);
    await deleteOrganismRecords(storage, config.nodeId, org);
    expect((await storage.listAllMemory({ prefix: 'aiperm.', limit: 10 })).items).toEqual([]);
    expect(await storage.listMemoryHistory('ai-permission', `aiperm.${org}`)).toEqual([]);
  });

  it('an erased account\'s name leaves the record and what the store kept of it', async () => {
    await set({ allow: 'approved' }, ai('mine', 'alice'));
    await forgetPersonInTeams(storage, config, { name: 'alice', ghii: ghii('alice') }, 'erased-1');
    const r = await readAiPermission(storage, org);
    expect(JSON.stringify(r)).not.toContain('alice');
    expect(r.organism).toMatchObject({ allow: 'approved', by: 'erased-1' });
    expect(JSON.stringify(await storage.listMemoryHistory('ai-permission', `aiperm.${org}`))).not.toContain('alice');
  });
});
