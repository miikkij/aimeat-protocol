/**
 * @file test/unit/agent-policy-removal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Removing the AI rules of an organism or a workspace (services/place/gate-policy.ts
 *   loosensPolicy) is a change that lets AIs do more, whichever code path writes or deletes the manifest:
 *   the organism's update, the workspace's update with rules or with a whole manifest, a memory write and
 *   a memory delete. An agent's removal waits for a person and changes nothing; a person's own removal,
 *   an agent's tightening and an agent's change of structure at level L3 run at once. AI rules sent with
 *   new spaces are written together with them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-policy-removal.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord, GHIIRecord, MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { loosensPolicy } from '../../src/services/place/gate-policy.js';
import { setOrganismAgentPolicy, type AgentPolicyInput } from '../../src/services/place/agent-policy-set.js';
import { organismPolicySettings } from '../../src/services/place/agent-policy.js';
import { readWorkspaceMetaRecord } from '../../src/services/place/meta-read.js';
import { updateWorkspaceMeta, WorkspaceMetaError, type UpdateWorkspaceOpts } from '../../src/services/workspace/meta.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { deleteMemoryRecord } from '../../src/services/memory-bin/bin.js';

const ORG = 'b47c0e2a-1111-4222-8333-9444555566bb';
const WS = 'ws-rules';
const ORG_MANIFEST = `organism.${ORG}.meta.manifest`;
const WS_MANIFEST = `organism.${ORG}.w.${WS}.meta.manifest`;
const SCOPES = ['organism:read', 'organism:write', 'memory:read', 'memory:write', 'memory:delete', 'memory:write-as-owner'];
const NOTES = { name: 'notes', namespace: 'shared.notes', backing: 'memory', mode: 'records' };

let config: AimeatConfig;
let storage: Storage;
let deps: { storage: Storage; config: AimeatConfig };
const now = () => new Date().toISOString();
const alice = () => `alice@${config.nodeId}`;
const agent = () => `claude#${alice()}`;
const person = () => ({ principal: alice(), owner: 'alice', roles: ['owner'], scopes: [] as string[] });
const ai = () => ({ principal: agent(), owner: 'alice', roles: ['agent'], scopes: SCOPES });

async function put(key: string, value: unknown): Promise<void> {
  await storage.setMemory({ key, ownerGaii: alice(), value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() } as MemoryRecord);
}

beforeEach(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now() });
  await storage.createGHII({ username: 'alice', nodeId: config.nodeId, ghii: alice(), displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() } as GHIIRecord);
  await storage.createAgent({ name: 'claude', owner: 'alice', gaii: agent(), publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: now(), lastSeen: now() } as never);
  await storage.createOrganism({
    id: ORG, name: 'Harbour', description: 'x', type: 'project', interests: [],
    creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'], admins: ['alice'], members: ['alice'], agentGaiis: [],
    boardId: 'board-rules', joinPolicy: 'invite', maxMembers: 100, visibility: 'private',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${ORG}`, createdAt: now(), updatedAt: now(),
  } as unknown as OrganismRecord);
  await storage.createMembership({ id: 'mem-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: now() } as OrganismMembershipRecord);
  await put(ORG_MANIFEST, { name: 'Harbour' });
  await put(`organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Notes', createdBy: 'alice' }] });
  await put(WS_MANIFEST, { manifestVersion: '1', id: ORG, name: 'Notes', kind: 'workspace', status: 'active', objectTypes: [NOTES] });
});

const setOrg = (who: ReturnType<typeof ai>, input: AgentPolicyInput) => setOrganismAgentPolicy(deps, ORG, who, input);
const updateWs = (who: ReturnType<typeof ai>, change: Partial<UpdateWorkspaceOpts>) =>
  updateWorkspaceMeta(storage, config, { orgId: ORG, ws: WS, callerOwner: 'alice', isAdmin: true, caller: who, ...change });
const codeOf = (run: Promise<unknown>) => run.then(() => 'written', (e: unknown) => (e instanceof WorkspaceMetaError ? e.code : Promise.reject(e)));
const write = (who: ReturnType<typeof ai>, key: string, value: unknown) =>
  writeMemoryRecord(deps, { principal: who.principal, targetGaii: alice(), roles: who.roles, scopes: who.scopes }, { key, value, visibility: 'private', pipeline: 'test' });
const orgLevel = async () => ((await organismPolicySettings(deps, ORG)).agent_policy_settings.level);
const wsManifest = async () => (await readWorkspaceMetaRecord(storage, ORG, WS, 'meta.manifest', config.nodeId))?.value as { policy?: Record<string, unknown>; objectTypes: { namespace: string }[] } | undefined;
const asked = async () => (await storage.listPendingApprovals(ORG)).filter(a => a.status === 'pending').map(a => a.action);

describe('removing the AI rules lets AIs do more', () => {
  it('a level or a list that is there before and neither after is a loosening; a change of what stays is judged as before', () => {
    expect(loosensPolicy({ autonomy: 'L3' }, {})).toBe(true);
    expect(loosensPolicy({ autonomy: 'L5' }, {})).toBe(true);
    expect(loosensPolicy({ alwaysGate: ['destructive'] }, {})).toBe(true);
    expect(loosensPolicy({}, {})).toBe(false);
    expect(loosensPolicy({ autonomy: 'L3' }, { autonomy: 'L3' })).toBe(false);
    expect(loosensPolicy({ autonomy: 'L3' }, { autonomy: 'L2' })).toBe(false);
  });
});

describe('an agent that removes the rules waits for a person', () => {
  it('on the organism\'s update', async () => {
    expect((await setOrg(person(), { level: 'L3', rules: ['Answer in Finnish.'] })).ok).toBe(true);
    expect(await setOrg(ai(), { level: null, always_ask: null })).toMatchObject({ ok: false, status: 403, code: 'AGENT_APPROVAL_REQUIRED' });
    expect(await setOrg(ai(), { level: null })).toMatchObject({ ok: false, code: 'AGENT_APPROVAL_REQUIRED' });
    expect(await orgLevel()).toBe('L3');
    expect(new Set(await asked())).toEqual(new Set(['agent-policy:escalate']));
  });

  it('on the workspace\'s update, with the rules alone, with a manifest that has none, and beside new spaces', async () => {
    await updateWs(person(), { agentPolicy: { level: 'L3' } });
    const spaces = [{ name: 'risks', namespace: 'shared.risks', mode: 'records' }];
    expect(await codeOf(updateWs(ai(), { agentPolicy: { level: null, always_ask: null } }))).toBe('AGENT_APPROVAL_REQUIRED');
    expect(await codeOf(updateWs(ai(), { manifest: { manifestVersion: '1', name: 'Notes', kind: 'workspace', objectTypes: [NOTES] } }))).toBe('AGENT_APPROVAL_REQUIRED');
    expect(await codeOf(updateWs(ai(), { addObjectTypes: spaces, agentPolicy: { level: null } }))).toBe('AGENT_APPROVAL_REQUIRED');
    expect(await wsManifest()).toMatchObject({ policy: { agentAutonomy: 'L3' }, objectTypes: [{ namespace: 'shared.notes' }] });
    expect(await asked()).toEqual(['agent-policy:escalate', 'agent-policy:escalate', 'agent-policy:escalate']);
  });

  it('on a memory write of either manifest', async () => {
    await setOrg(person(), { level: 'L3' });
    await updateWs(person(), { agentPolicy: { level: 'L3' } });
    expect(await write(ai(), ORG_MANIFEST, { name: 'Harbour' })).toMatchObject({ ok: false, code: 'AGENT_APPROVAL_REQUIRED' });
    expect(await write(ai(), WS_MANIFEST, { manifestVersion: '1', id: ORG, name: 'Notes', kind: 'workspace', status: 'active', objectTypes: [NOTES] })).toMatchObject({ ok: false, code: 'AGENT_APPROVAL_REQUIRED' });
    expect(await orgLevel()).toBe('L3');
    expect((await wsManifest())?.policy?.agentAutonomy).toBe('L3');
    expect(await asked()).toEqual(['agent-policy:escalate', 'agent-policy:escalate']);
  });

  it('on a delete of the manifest, also where a delete itself does not wait', async () => {
    const remove = (who: ReturnType<typeof ai>, key: string) => deleteMemoryRecord(deps, { caller: who.principal, ownerName: 'alice', key, roles: who.roles, scopes: who.scopes, ownerScope: true });
    await setOrg(person(), { level: 'L5', always_ask: ['publish'] });
    await updateWs(person(), { agentPolicy: { level: 'L5', always_ask: ['pay'] } });
    await put(`organism.${ORG}.shared.list`, { n: 1 });
    // The rules let a delete through, so another record goes at once.
    expect((await remove(ai(), `organism.${ORG}.shared.list`)).ok).toBe(true);
    for (const key of [ORG_MANIFEST, WS_MANIFEST]) expect(await remove(ai(), key)).toMatchObject({ ok: false, code: 'AGENT_APPROVAL_REQUIRED' });
    expect(await orgLevel()).toBe('L5');
    expect((await wsManifest())?.policy?.alwaysGate).toEqual(['pay']);
    expect(await asked()).toEqual(['agent-policy:escalate', 'agent-policy:escalate']);
    expect((await remove(person(), WS_MANIFEST)).ok).toBe(true);
  });

  it('and after the approval the same call removes them once', async () => {
    await setOrg(person(), { level: 'L3' });
    const remove = () => setOrg(ai(), { level: null, always_ask: null });
    expect((await remove()).ok).toBe(false);
    const [approval] = await storage.listPendingApprovals(ORG);
    await storage.updatePendingApproval(approval.id, { status: 'approved', decidedAt: now(), updatedAt: now() });
    expect((await remove()).ok).toBe(true);
    expect(await orgLevel()).toBeNull();
  });
});

describe('the uses that stay', () => {
  it('a person removes the level with one press, on the organism and on a workspace', async () => {
    await setOrg(person(), { level: 'L3' });
    await updateWs(person(), { agentPolicy: { level: 'L3' } });
    expect((await setOrg(person(), { level: null, always_ask: null })).ok).toBe(true);
    await updateWs(person(), { agentPolicy: { level: null, always_ask: null } });
    expect(await orgLevel()).toBeNull();
    expect((await wsManifest())?.policy?.agentAutonomy).toBeUndefined();
  });

  it('an agent sets the first rules, tightens them, writes and removes written rules, and adds a space at L3 with no wait', async () => {
    expect((await setOrg(ai(), { level: 'L3' })).ok).toBe(true);
    expect((await setOrg(ai(), { rules: ['Answer in Finnish.'] })).ok).toBe(true);
    expect((await setOrg(ai(), { rules: null })).ok).toBe(true);
    await updateWs(ai(), { addObjectTypes: [{ name: 'risks', namespace: 'shared.risks', mode: 'records' }] });
    expect((await setOrg(ai(), { level: 'L2' })).ok).toBe(true);
    expect(await orgLevel()).toBe('L2');
    expect((await wsManifest())?.objectTypes.map(o => o.namespace)).toEqual(['shared.notes', 'shared.risks']);
    expect(await asked()).toEqual([]);
  });

  it('a place with written rules only has no level to lose', async () => {
    await setOrg(person(), { rules: ['Answer in Finnish.'] });
    expect((await setOrg(ai(), { rules: null })).ok).toBe(true);
  });
});

describe('AI rules sent with new spaces', () => {
  const spaces = [{ name: 'risks', namespace: 'shared.risks', mode: 'records' }];

  it('both are written, and the answer names both', async () => {
    const out = await updateWs(person(), { addObjectTypes: spaces, agentPolicy: { level: 'L2', rules: ['Name the source.'] }, name: 'Harbour notes' });
    expect(out).toMatchObject({ added: ['risks'], updated: expect.arrayContaining(['manifest', 'agent_policy']) });
    expect(await wsManifest()).toMatchObject({ name: 'Harbour notes', policy: { agentAutonomy: 'L2', agentRules: ['Name the source.'] }, objectTypes: [{ namespace: 'shared.notes' }, { namespace: 'shared.risks' }] });
  });

  it('the rules are written also when every space is there already', async () => {
    const out = await updateWs(person(), { addObjectTypes: [NOTES], agentPolicy: { level: 'L2' } });
    expect(out).toMatchObject({ added: [], skipped: ['notes'] });
    expect((await wsManifest())?.policy?.agentAutonomy).toBe('L2');
  });

  it('spaces alone leave the rules as they were', async () => {
    await updateWs(person(), { agentPolicy: { level: 'L4' } });
    await updateWs(person(), { addObjectTypes: spaces });
    expect(await wsManifest()).toMatchObject({ policy: { agentAutonomy: 'L4' }, objectTypes: [{ namespace: 'shared.notes' }, { namespace: 'shared.risks' }] });
  });
});
