/**
 * @file test/unit/erasure-name-reuse-grants.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Alice erases her account, and later somebody makes an account and an agent of the same
 *   names. What bob, an organism, an app or the node had recorded for alice, for her agent or for an app
 *   acting for her must not count for them, and what is recorded for others stays:
 *
 *   - bob's answer that his living document may use his AI for what they publish, and the question that waits
 *   - bob's grant on his MCP server, also one written in the app form
 *   - her own records of the agent: goals, workflow consents, connectors, outside recipes, workspaces
 *   - the stops of all agents, group conversations, app roles and AI functions
 *
 *   And the step that clears the accounts erased earlier from the group conversations
 *   (services/conversation/erased-members.ts) keeps everybody who is not one of them.
 *
 *   Real SQLite store, real services. Each record on its own is agent-grants-removed.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/erasure-name-reuse-grants.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 11).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { NO_STOPS, bindStopState } from '../../src/services/agent-record/stop-rules.js';
import { changeStopState, loadStopState } from '../../src/services/agent/stop-state.js';
import { checkDefinition, type AiFunctionRecord } from '../../src/services/ai-functions-record/definition.js';
import { functionRecords, rowFor, upsertRow } from '../../src/services/ai-functions-record/store.js';
import { readMscRoles, updateMscRoles } from '../../src/services/app-record/msc-roles-records.js';
import { CONNECTORS_KEY } from '../../src/services/connector/registry.js';
import { clearErasedGroupMembersOnce } from '../../src/services/conversation/erased-members.js';
import { buildGoal } from '../../src/services/goals/internal/goals-create.js';
import { createGoalRecord, readGoal, updateGoal, type GoalAccess } from '../../src/services/goals/goals-store.js';
import { livingSpendHold, livingSpendHoldKey } from '../../src/services/living/pulse-spend.js';
import { listMcpGrants, putMcpGrant, resolveMcpAccess } from '../../src/services/mcp-client/grants.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import { WORKFLOW_CONSENT_PREFIX } from '../../src/services/workflow/team-consent.js';
import { activateEngagement, listByWorkspace } from '../../src/services/workspace/engagements.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'node-test';
const [ALICE, BOB] = ['alice', 'bob'].map(n => `${n}@${NODE}`) as [string, string];
const SCOUT = `scout#${ALICE}`;
const HELPER = `helper#${BOB}`;
const DESK = `eco:desk#${ALICE}`;
const AT = '2026-12-01T00:00:00.000Z';

let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };

const at = () => new Date().toISOString();
async function account(name: string): Promise<void> {
  await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: at() } as never);
  await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at(), updatedAt: at() } as never);
}
async function agent(gaii: string): Promise<void> {
  const [name, rest] = gaii.split('#') as [string, string];
  await storage.createAgent({
    name, owner: rest.split('@')[0], gaii, publicKey: `pk-${name}`, trustScore: 50, morselBalance: 0,
    capabilities: [], defaultScopes: ['memory:read'], createdAt: at(), lastSeen: at(),
  } as never);
}
const put = (ownerGaii: string, key: string, value: unknown) => storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at(), updatedAt: at() } as never);
const valueOf = async (ownerGaii: string, key: string) => (await storage.getMemory(ownerGaii, key))?.value;
/** Alice goes, and a new alice with a new scout comes. */
async function aliceIsSomebodyElse(): Promise<void> {
  const out = await eraseOwner(storage, NODE, 'alice', config);
  expect(out.deletionLog.filter(l => /failed/i.test(l))).toEqual([]);
  expect(await storage.getOwner('alice')).toBeNull();
  await account('alice');
  await agent(SCOUT);
}

beforeEach(async () => {
  setThisNodeId(NODE);
  bindStopState(NO_STOPS);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  deps = { storage, config };
  await account('alice');
  await account('bob');
  await agent(SCOUT);
  await agent(HELPER);
});

describe('what bob had recorded for alice, her agent and her app', () => {
  const DOC = 'living.week';
  const publish = (who: string) => storage.upsertMemoryWriteTally([{ ownerGaii: BOB, key: DOC, writerPrincipal: who, writeCount: 1, deleteCount: 0, at: at() }]);

  it('his living document: the next holder of a name asks him again, his own agent does not', async () => {
    const allowed = { allowedAt: AT };
    await put(BOB, livingSpendHoldKey(DOC), { spenders: { [ALICE]: allowed, [SCOUT]: allowed, [DESK]: allowed, [HELPER]: allowed } });
    await aliceIsSomebodyElse();
    expect(await valueOf(BOB, livingSpendHoldKey(DOC))).toEqual({ spenders: { [HELPER]: allowed } });
  });

  it('the question about it that waits is closed', async () => {
    await put(BOB, DOC, { title: 'Week' });
    await publish(SCOUT);
    expect(await livingSpendHold(deps, BOB, DOC, 'Week', { title: 'Week' })).toMatchObject({ declined: false, requestId: expect.any(String) });
    const states = async () => (await listPublishRequests(storage, BOB)).map(r => [r.kind, r.state]);
    expect(await states()).toEqual([['living-ai-spend', 'awaiting_owner']]);
    await aliceIsSomebodyElse();
    expect(await states()).toEqual([['living-ai-spend', 'outdated']]);
    expect(await valueOf(BOB, livingSpendHoldKey(DOC))).toEqual({ spenders: {} });
  });

  it('his MCP server: the tools he gave them are not given to the next holders', async () => {
    const server = { id: 'srv-1', slug: 'tickets', ownerGhii: BOB, toolCache: [] } as never;
    const grant = (grantee: string, tools: string[] | '*' = '*') => putMcpGrant(storage, { type: 'aimeat:McpGrant', ownerGhii: BOB, server: 'tickets', serverId: 'srv-1', grantee, tools, expires: null, grantedBy: BOB, grantedAt: AT });
    const close = `scout#${ALICE}.example`;
    for (const id of [ALICE, SCOUT, DESK, 'app:alice/notes.html', HELPER, close, 'app:bob/notes.html']) await grant(id);
    await grant('*', ['list_issues']);
    const may = async (grantee: string) => (await resolveMcpAccess({ storage, server, grantee, tool: 'close_issue', scopes: ['mcp:use'] })).allowed;
    expect(await may(SCOUT)).toBe(true);
    await aliceIsSomebodyElse();
    expect((await listMcpGrants(storage, BOB)).map(g => g.grantee).sort()).toEqual(['*', 'app:bob/notes.html', HELPER, close].sort());
    for (const id of [ALICE, SCOUT, DESK, `eco:notes#${ALICE}`]) expect(await may(id)).toBe(false);
    expect(await may(HELPER)).toBe(true);
  });
});

describe('the records of her own and of the node', () => {
  it('the new alice and the new scout hold nothing of the earlier ones', async () => {
    const access: GoalAccess = { ownerGhii: ALICE, ownerName: 'alice', person: true, agent: null, who: 'owner' };
    const goal = buildGoal(access, { statement: 'Summarise the week.', works: [{ title: 'Collect' }] } as never);
    await createGoalRecord(deps, ALICE, goal);
    await updateGoal(deps, ALICE, goal.id, cur => ({ ...cur, coordinator: 'scout', modelSpendAllowed: [SCOUT] }));
    const consent = `${WORKFLOW_CONSENT_PREFIX}org-1.ws-1.weekly`;
    await put(ALICE, consent, { type: 'aimeat.workflow-consent/v1', organism: 'org-1', ws: 'ws-1', workflow: 'weekly', steps: { a: { fingerprint: 'f', kind: 'agent', agent: 'scout', allowedAt: AT } } });
    await put(ALICE, CONNECTORS_KEY, { connectors: [], wanted: { scout: 'c1' } });
    await storage.upsertAutomationRecipe({ id: 'r1', owner: 'alice', app: 'drum-news', trigger: { kind: 'data-published', keyGlob: 'news.*' }, agents: ['scout'], organism: null, email: true, requireApproval: true, enabled: true, createdAt: AT, updatedAt: AT });
    const place = { orgId: 'org-1', ws: 'ws-1', contract: 'intake' };
    await activateEngagement(storage, NODE, { ...place, by: 'alice', agentGaii: SCOUT });
    await activateEngagement(storage, NODE, { ...place, by: 'bob', agentGaii: HELPER });
    const stop = { at: AT, by: BOB, incident: 'i1' };
    await changeStopState(deps, cur => ({ ...cur, node: { ...stop, except: [SCOUT, HELPER] }, owners: { alice: { ...stop, by: ALICE, agents: [SCOUT] } } }) as never);
    const role = (kind: 'agent' | 'person', id: string) => ({ service: 'mail', role: 'reader', subject: { kind, id }, by: BOB, at: AT });
    await updateMscRoles(storage, 'app-1', cur => ({ ...cur, grants: [role('agent', SCOUT), role('person', 'alice'), role('agent', HELPER)] }));
    const def = checkDefinition({ name: 'sum', version: '1.0.0', title: 'T', summary: 'S', prompt: 'x', input: { type: 'object' }, output: { type: 'object' } });
    if (!def.ok) throw new Error(def.message);
    const shared = { ...def.value, visibility: { ...def.value.visibility, grants: [SCOUT, ALICE, HELPER] } };
    await functionRecords(storage).put(BOB, 'sum', { spec: 'aimeat.ai-function/v1', name: 'sum', ownerGhii: BOB, current: '1.0.0', versions: [{ version: '1.0.0', def: shared, publishedAt: AT, publishedBy: BOB }], createdAt: AT, updatedAt: AT } as AiFunctionRecord);
    await upsertRow(storage, rowFor('bob', BOB, shared, { visibility: 'private', status: 'active', now: AT }));
    await storage.createConversation({ id: 'trip', kind: 'group', subject: 'Trip', participants: [BOB, SCOUT, ALICE], createdBy: BOB, invited: [], createdAt: AT, updatedAt: AT } as never);

    await aliceIsSomebodyElse();
    expect(await readGoal(deps, ALICE, goal.id)).toBeNull();
    expect(await valueOf(ALICE, consent)).toBeUndefined();
    expect(await valueOf(ALICE, CONNECTORS_KEY)).toBeUndefined();
    expect(await storage.listAutomationRecipesByOwner('alice')).toEqual([]);
    expect((await listByWorkspace(storage, 'org-1', 'ws-1')).map(e => e.agent)).toEqual([HELPER]);
    const stops = await loadStopState(deps);
    expect(stops.node?.except).toEqual([HELPER]);
    expect(stops.owners).toEqual({});
    expect((await readMscRoles(storage, 'app-1'))?.grants.map(g => g.subject.id)).toEqual([HELPER]);
    expect((await functionRecords(storage).get(BOB, 'sum'))?.versions[0]?.def.visibility?.grants).toEqual([HELPER]);
    expect((await storage.listIdentitiesNamedInConversations(NODE)).filter(n => n.identity.endsWith(ALICE))).toEqual([]);
    bindStopState(NO_STOPS);
  });
});

describe('the step that clears the accounts erased earlier from the groups', () => {
  const FAR = 'dave@home-node';
  async function group(id: string, over: Record<string, unknown>): Promise<void> {
    await storage.createConversation({ id, kind: 'group', subject: id, participants: [BOB], createdBy: BOB, invited: [], createdAt: AT, updatedAt: AT, ...over } as never);
  }
  const named = async (id: string) => {
    const c = (await storage.getConversation(id))!;
    return { members: c.participants, invited: c.invited ?? [], opener: c.createdBy };
  };

  it('everybody else stays: other nodes, an account from another server, the operators\' address, reserved names', async () => {
    // A member account: a person of another server with an account row here.
    await account('erin');
    await storage.updateOwner('erin', { managedBy: 'federation:home-node' } as never);
    const others = [FAR, `alice@${NODE}-2`, `alice@${NODE}.example`, `scout#${FAR}`, `erin@${NODE}`, 'support@operators', `system@${NODE}`, `anonymous@${NODE}`, ALICE, SCOUT, DESK];
    await group('all', { participants: [BOB, ...others], invited: [`carol@${NODE}x`] });
    const before = await named('all');
    expect(await clearErasedGroupMembersOnce(storage, config)).toEqual({ cleared: 0, asked: 0, contacts: 0 });
    expect(await named('all')).toEqual(before);
  });
});
