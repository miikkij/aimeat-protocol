/**
 * @file test/unit/agent-grants-removed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A removed agent goes out of every record that gives something to agents by name or by
 *   GAII (services/agent/internal/forget-agent-grants.ts). A GAII is rebuilt from the name, so without it a new
 *   agent of the same name had what the owner gave the removed one: it wrote a company's page unasked.
 *
 *   Every case uses the real removal (services/agents/remove-agent.ts) on the real SQLite store, with two
 *   agents in the record: scout, which is removed, and painter, whose entry must stay as it was. The
 *   boot step that does the same for agents removed earlier is the first group.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-grants-removed.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, the search inside records).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { logger } from '../../src/utils/logger.js';
import { clearRemovedAgentGrantsOnce } from '../../src/services/agent/clear-removed-agent-grants-once.js';
import { removeAgent } from '../../src/services/agents/remove-agent.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { allowCompanyPageWriter, companyPageWriteRefusal } from '../../src/services/company/company-page-key.js';
import { readStanding, setStandingWords, withStandingWords } from '../../src/services/ai-standing/settings.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import { fileAsk } from '../../src/services/publish-requests/ask.js';
import { livingSpendHoldKey } from '../../src/services/living/pulse-spend.js';
import { buildGoal } from '../../src/services/goals/internal/goals-create.js';
import { createGoalRecord, readGoal, updateGoal, type GoalAccess } from '../../src/services/goals/goals-store.js';
import { WORKFLOW_CONSENT_PREFIX } from '../../src/services/workflow/team-consent.js';
import { readMscRoles, updateMscRoles } from '../../src/services/app-record/msc-roles-records.js';
import { listMcpGrants, putMcpGrant } from '../../src/services/mcp-client/grants.js';
import { applyPlaceDefault, placeAgentScopes, undoPlaceDefault } from '../../src/services/agent/place-agent-scopes.js';
import { CONNECTORS_KEY } from '../../src/services/connector/registry.js';
import { changeStopState, loadStopState } from '../../src/services/agent/stop-state.js';
import { NO_STOPS, bindStopState } from '../../src/services/agent-record/stop-rules.js';
import { functionRecords, rowFor, upsertRow } from '../../src/services/ai-functions-record/store.js';
import { checkDefinition, type AiFunctionRecord } from '../../src/services/ai-functions-record/definition.js';
import { activateEngagement, listByWorkspace, retireEngagement } from '../../src/services/workspace/engagements.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const SCOUT = `scout#${ALICE}`;
const PAINTER = `painter#${ALICE}`;

let storage: Storage;
let config: AimeatConfig;

async function agent(name: string, defaultScopes: string[] = [], extra: Record<string, unknown> = {}): Promise<void> {
  const at = new Date().toISOString();
  await storage.createAgent({
    name, owner: 'alice', gaii: `${name}#${ALICE}`, publicKey: `pk-${name}`, trustScore: 50, morselBalance: 0,
    capabilities: [], defaultScopes, createdAt: at, lastSeen: at, registeredBy: 'alice', ...extra,
  } as never);
}
async function removeScout(): Promise<void> {
  const out = await removeAgent({ storage, config, closeMcpSessions: () => 0 }, { owner: 'alice', principal: 'alice', ownerInPerson: true }, 'scout');
  expect(out).toMatchObject({ ok: true });
}
async function put(ownerGaii: string, key: string, value: unknown): Promise<void> {
  const at = new Date().toISOString();
  await storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
}
const valueOf = async (ownerGaii: string, key: string) => (await storage.getMemory(ownerGaii, key))?.value as Record<string, never>;

beforeEach(async () => {
  setThisNodeId(NODE);
  bindStopState(NO_STOPS);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  const at = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  }
  await agent('scout');
  await agent('painter');
});

describe('an agent removed before its removal cleared these records (clearRemovedAgentGrantsOnce)', () => {
  const page = async (): Promise<string> => {
    const made = await createCompany(storage, ALICE, { name: 'Alice Salon' } as never) as unknown as { id?: string; company?: { id: string } };
    return made.id ?? made.company!.id;
  };
  const refused = async (id: string, gaii: string): Promise<boolean> => !!await companyPageWriteRefusal({ storage, config }, ALICE, id,
    { requester: { principal: gaii, kind: 'agent', sub: gaii } as never, inPerson: false, writesCompany: false });

  it('the start of the node clears it once, and the next agent of the name is asked about again', async () => {
    const id = await page();
    for (const gaii of [SCOUT, PAINTER]) await allowCompanyPageWriter({ storage, config }, ALICE, id, gaii, `req-${gaii}`);
    await updateMscRoles(storage, 'app-1', cur => ({ ...cur, grants: [SCOUT, PAINTER].map(gaii => ({ service: 'mail', role: 'reader', subject: { kind: 'agent' as const, id: gaii }, by: BOB, at: '2026-12-01T00:00:00.000Z' })) }));
    await putMcpGrant(storage, { type: 'aimeat:McpGrant', ownerGhii: ALICE, server: 'tickets', serverId: 's1', grantee: SCOUT, tools: '*', expires: null, grantedBy: ALICE, grantedAt: '2026-12-01T00:00:00.000Z' });
    // The removal as it was: the agent goes, its entries stay.
    await storage.deleteAgent(SCOUT);
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [SCOUT] });

    await agent('scout');
    expect(await refused(id, SCOUT)).toBe(true);
    expect(await refused(id, PAINTER)).toBe(false);
    expect((await readMscRoles(storage, 'app-1'))!.grants.map(g => g.subject.id)).toEqual([PAINTER]);
    expect(await listMcpGrants(storage, ALICE)).toEqual([]);
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toBeNull();
  });

  it('an agent that exists, an ecosystem app, another node\'s agent and a name with no agent yet keep their entries', async () => {
    const id = await page();
    await allowCompanyPageWriter({ storage, config }, ALICE, id, SCOUT, 'req-1');
    const others = [`eco:shop#${ALICE}`, 'reader#alice@node-other', `reader#alice@${NODE}-2`];
    await updateMscRoles(storage, 'app-1', cur => ({ ...cur, grants: others.map(gaii => ({ service: 'mail', role: 'reader', subject: { kind: 'agent' as const, id: gaii }, by: BOB, at: '2026-12-01T00:00:00.000Z' })) }));
    const goal = { note: 'planned', coordinator: 'helper' };
    await put(ALICE, 'agent-goals.g-plan', goal);
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [] });
    expect(await refused(id, SCOUT)).toBe(false);
    expect((await readMscRoles(storage, 'app-1'))!.grants.map(g => g.subject.id)).toEqual(others);
    expect(await valueOf(ALICE, 'agent-goals.g-plan')).toEqual(goal);
  });
});

describe('a new agent of the same name starts without what the owner gave the removed one', () => {
  it('a company page: the removed agent may not write it, and the owner is asked again', async () => {
    const made = await createCompany(storage, ALICE, { name: 'Alice Salon' } as never) as unknown as { id?: string; company?: { id: string } };
    const id = made.id ?? made.company!.id;
    const ctx = { storage, config };
    const writer = (name: string) => ({ requester: { principal: `${name}#${ALICE}`, kind: 'agent', name } as never, inPerson: false, writesCompany: false });
    await allowCompanyPageWriter(ctx, ALICE, id, SCOUT, 'req-1');
    await allowCompanyPageWriter(ctx, ALICE, id, PAINTER, 'req-2');
    expect(await companyPageWriteRefusal(ctx, ALICE, id, writer('scout'))).toBeNull();

    await removeScout();
    await agent('scout');
    expect(await companyPageWriteRefusal(ctx, ALICE, id, writer('scout'))).toMatchObject({ ok: false, status: 403 });
    expect(await companyPageWriteRefusal(ctx, ALICE, id, writer('painter'))).toBeNull();
  });

  it('a question that still waits is closed, and a new agent of the name is not told its answer', async () => {
    const made = await createCompany(storage, ALICE, { name: 'Alice Salon' } as never) as unknown as { id?: string; company?: { id: string } };
    const id = made.id ?? made.company!.id;
    const ctx = { storage, config };
    for (const name of ['scout', 'painter']) {
      await companyPageWriteRefusal(ctx, ALICE, id, { requester: { principal: `${name}#${ALICE}`, kind: 'agent', sub: `${name}#${ALICE}` } as never, inPerson: false, writesCompany: false });
    }
    const states = async () => Object.fromEntries((await listPublishRequests(storage, ALICE)).map(r => [r.target.writer, r.state]));
    expect(await states()).toEqual({ [SCOUT]: 'awaiting_owner', [PAINTER]: 'awaiting_owner' });

    await removeScout();
    expect(await states()).toEqual({ [SCOUT]: 'outdated', [PAINTER]: 'awaiting_owner' });
    expect((await storage.listAgentV2Messages('alice', { to: SCOUT, limit: 10 } as never)).filter(m => m.to === SCOUT)).toEqual([]);
  });

  it('a living document: the permission to refresh with the owner\'s AI', async () => {
    const key = livingSpendHoldKey('living.week');
    const at = '2026-12-01T00:00:00.000Z';
    await put(ALICE, key, { spenders: { [SCOUT]: { allowedAt: at }, [PAINTER]: { allowedAt: at } } });
    await removeScout();
    expect(await valueOf(ALICE, key)).toEqual({ spenders: { [PAINTER]: { allowedAt: at } } });
  });

  it('Allow always: the removed agent leaves the setting, so a word the owner gives the new one stays its own', async () => {
    const WORD = 'publish:public';
    await setStandingWords({ storage, config }, ALICE, [WORD], ALICE);
    expect(Object.keys((await readStanding(storage, ALICE)).given).sort()).toEqual([PAINTER, SCOUT]);

    await removeScout();
    const rec = await readStanding(storage, ALICE);
    expect(Object.keys(rec.given)).toEqual([PAINTER]);
    expect(rec.words).toHaveProperty([WORD]);

    await agent('scout', await withStandingWords(storage, config, SCOUT, ['memory:read', WORD]));
    await setStandingWords({ storage, config }, ALICE, [], ALICE);
    expect((await storage.getAgent(SCOUT))?.defaultScopes).toContain(WORD);
  });

  it('a goal: coordinator, substitute, who takes its works, the allowance and a work it had taken', async () => {
    const deps = { storage, config };
    const access: GoalAccess = { ownerGhii: ALICE, ownerName: 'alice', person: true, agent: null, who: 'owner' };
    const goal = buildGoal(access, { statement: 'Summarise the week.', works: [{ title: 'Collect' }, { title: 'Write' }] } as never);
    await createGoalRecord(deps, ALICE, goal);
    await updateGoal(deps, ALICE, goal.id, cur => ({
      ...cur, coordinator: 'scout', substitute: { agent: 'scout' },
      participants: { ...cur.participants, agents: ['scout', 'painter'] }, modelSpendAllowed: [SCOUT, PAINTER],
      works: cur.works.map((w, i) => (i === 0
        ? { ...w, status: 'claimed' as const, claimedBy: 'scout', claimedAt: cur.createdAt }
        : { ...w, status: 'claimed' as const, claimedBy: 'painter', claimedAt: cur.createdAt, exclude: ['scout'] })),
    }));

    await removeScout();
    const now = (await readGoal(deps, ALICE, goal.id))!;
    expect(now.coordinator).toBeNull();
    expect(now.substitute).toBe('node');
    expect(now.participants.agents).toEqual(['painter']);
    expect(now.modelSpendAllowed).toEqual([PAINTER]);
    expect(now.works[0]).toMatchObject({ status: 'open' });
    expect(now.works[0]!.claimedBy).toBeUndefined();
    expect(now.works[1]).toMatchObject({ status: 'claimed', claimedBy: 'painter', exclude: [] });
    expect(now.status).toBe('active');
  });

  it('a workspace workflow: the member\'s consent for a step the agent does', async () => {
    const key = `${WORKFLOW_CONSENT_PREFIX}org-1.ws-1.weekly`;
    const step = (name: string) => ({ fingerprint: `f-${name}`, kind: 'agent', agent: name, allowedAt: '2026-12-01T00:00:00.000Z' });
    const ai = { fingerprint: 'f-ai', kind: 'ai', allowedAt: '2026-12-01T00:00:00.000Z' };
    await put(ALICE, key, { type: 'aimeat.workflow-consent/v1', organism: 'org-1', ws: 'ws-1', workflow: 'weekly', steps: { a: step('scout'), b: step('painter'), c: ai } });
    await removeScout();
    expect(((await valueOf(ALICE, key)) as unknown as { steps: unknown }).steps).toEqual({ b: step('painter'), c: ai });
  });

  it('a role in a service an app calls, in another person\'s app too', async () => {
    const grant = (id: string, kind = 'agent') => ({ service: 'mail', role: 'reader', subject: { kind: kind as 'agent', id }, by: BOB, at: '2026-12-01T00:00:00.000Z' });
    await updateMscRoles(storage, 'app-1', cur => ({ ...cur, grants: [grant(SCOUT), grant(PAINTER), grant('scout', 'group')] }));
    await removeScout();
    expect((await readMscRoles(storage, 'app-1'))!.grants.map(g => g.subject.id)).toEqual([PAINTER, 'scout']);
  });

  it('a grant on an attached MCP server, live and in the bin', async () => {
    const grant = (grantee: string, serverId: string) => ({ type: 'aimeat:McpGrant' as const, ownerGhii: ALICE, server: 'tickets', serverId, grantee, tools: '*' as const, expires: null, grantedBy: ALICE, grantedAt: '2026-12-01T00:00:00.000Z' });
    for (const g of [grant(SCOUT, 's1'), grant(PAINTER, 's1'), grant('*', 's1'), grant(SCOUT, 's2')]) await putMcpGrant(storage, g);
    await storage.deleteMemory('mcp-grant', `${ALICE}/s2/${SCOUT}`);
    await removeScout();
    expect((await listMcpGrants(storage, ALICE)).map(g => g.grantee).sort()).toEqual(['*', PAINTER]);
    expect((await storage.listDeletedMemory('mcp-grant')).filter(r => r.key.endsWith(SCOUT))).toEqual([]);
  });

  it('a store place: the new agent gets the default the place gives a new agent', async () => {
    config = { ...config, maxAgentScopes: ['*'], siteLinks: { ...config.siteLinks, purchasePlan: 'https://node.test/plan' } } as AimeatConfig;
    const word = placeAgentScopes(config)!.find(w => w !== 'memory:read')!;
    expect(await applyPlaceDefault(storage, config, SCOUT, ['memory:read'])).toContain(word);
    expect(await applyPlaceDefault(storage, config, PAINTER, ['memory:read'])).toContain(word);
    await removeScout();
    expect(await applyPlaceDefault(storage, config, SCOUT, ['memory:read'])).toContain(word);
    expect(await applyPlaceDefault(storage, config, PAINTER, ['memory:read'])).toEqual(['memory:read']);
  });

  it('an approval that made no agent after all: the next approval gives the place\'s default and the Allow always words', async () => {
    config = { ...config, maxAgentScopes: ['*'], siteLinks: { ...config.siteLinks, purchasePlan: 'https://node.test/plan' } } as AimeatConfig;
    await setStandingWords({ storage, config }, ALICE, ['publish:public'], ALICE);
    const helper = `helper#${ALICE}`;
    const first = await applyPlaceDefault(storage, config, helper, ['memory:read']);
    expect(first.length).toBeGreaterThan(2);
    expect(first).toContain('publish:public');
    expect((await readStanding(storage, ALICE)).given).toHaveProperty([helper]);
    await undoPlaceDefault(storage, config, helper);
    expect((await readStanding(storage, ALICE)).given).not.toHaveProperty([helper]);
    expect(await applyPlaceDefault(storage, config, helper, ['memory:read'])).toEqual(first);
  });

  it('a computer: the order to run there, its agents and their reported programs', async () => {
    const program = { hash: 'h', status: 'allowed', runner: 'r', wake: null, source: null, since: null, reported_at: '2026-12-01T00:00:00.000Z' };
    const asks = { h: { decision: 'allowed', decided_at: '2026-12-01T00:00:00.000Z', request_id: null, agent: 'scout' } };
    await put(ALICE, CONNECTORS_KEY, {
      connectors: [{ id: 'c1', given_name: 'Desk', reported_name: 'desk', first_seen: 'x', last_seen: 'x', run_modes: null, agents: ['painter', 'scout'], programs: { scout: program, painter: program }, program_asks: asks }],
      wanted: { scout: 'c1', painter: 'c1' },
    });
    await removeScout();
    const reg = await valueOf(ALICE, CONNECTORS_KEY) as unknown as { wanted: unknown; connectors: Array<Record<string, unknown>> };
    expect(reg.wanted).toEqual({ painter: 'c1' });
    // The decision is on the program itself, so it stays with the computer.
    expect(reg.connectors[0]).toMatchObject({ given_name: 'Desk', agents: ['painter'], programs: { painter: program }, program_asks: asks });
    expect(reg.connectors[0]!.programs).not.toHaveProperty('scout');
  });

  it('Stop all: the new agent is not among those the operator left running', async () => {
    const stop = { at: '2026-12-01T00:00:00.000Z', by: BOB, incident: 'i1' };
    await changeStopState({ storage, config }, cur => ({ ...cur, node: { ...stop, except: [SCOUT, PAINTER] }, owners: { alice: { ...stop, by: ALICE, agents: [SCOUT, PAINTER] } } }) as never);
    await removeScout();
    const state = await loadStopState({ storage, config });
    expect(state.node?.except).toEqual([PAINTER]);
    expect(state.owners.alice?.agents).toEqual([PAINTER]);
    bindStopState(NO_STOPS);
  });

  it('an AI function another person shared with the agent', async () => {
    const r = checkDefinition({ name: 'sum', version: '1.0.0', title: 'T', summary: 'S', prompt: 'x', input: { type: 'object' }, output: { type: 'object' } });
    if (!r.ok) throw new Error(r.message);
    const at = new Date().toISOString();
    const def = { ...r.value, visibility: { ...r.value.visibility, grants: [SCOUT, PAINTER, ALICE] } };
    await functionRecords(storage).put(BOB, 'sum', { spec: 'aimeat.ai-function/v1', name: 'sum', ownerGhii: BOB, current: '1.0.0', versions: [{ version: '1.0.0', def, publishedAt: at, publishedBy: BOB }], createdAt: at, updatedAt: at } as AiFunctionRecord);
    await upsertRow(storage, rowFor('bob', BOB, def, { visibility: 'private', status: 'active', now: at }));
    await removeScout();
    expect((await functionRecords(storage).get(BOB, 'sum'))!.versions[0]!.def.visibility?.grants).toEqual([PAINTER, ALICE]);
  });

  it('a workspace the agent was taken off: a new agent of the name is not off it', async () => {
    const at = { orgId: 'org-1', ws: 'ws-1', contract: 'intake', by: 'alice' };
    await retireEngagement(storage, NODE, { ...at, agentGaii: SCOUT });
    await activateEngagement(storage, NODE, { ...at, agentGaii: PAINTER });
    await removeScout();
    expect((await listByWorkspace(storage, 'org-1', 'ws-1')).map(e => e.agent)).toEqual([PAINTER]);
  });

  it('a group conversation: the owner keeps it, a new agent of the name is not in it', async () => {
    const at = new Date().toISOString();
    await storage.createConversation({ id: 'g1', kind: 'group', subject: 'Trip', participants: [BOB, SCOUT, PAINTER], createdBy: BOB, invited: [], createdAt: at, updatedAt: at } as never);
    await storage.createConversation({ id: 'g2', kind: 'group', subject: 'Plan', participants: [BOB], createdBy: BOB, invited: [SCOUT, `carol@${NODE}`], createdAt: at, updatedAt: at } as never);
    await removeScout();
    expect((await storage.getConversation('g1'))!.participants).toEqual([BOB, ALICE, PAINTER]);
    expect((await storage.getConversation('g2'))!.invited).toEqual([`carol@${NODE}`]);
  });

  it('an outside app\'s recipe that starts the agent', async () => {
    const at = new Date().toISOString();
    await storage.upsertAutomationRecipe({ id: 'r1', owner: 'alice', app: 'drum-news', trigger: { kind: 'data-published', keyGlob: 'news.*' }, agents: ['scout', 'painter'], organism: null, email: true, requireApproval: true, enabled: true, createdAt: at, updatedAt: at });
    await removeScout();
    expect(await storage.getAutomationRecipe('alice', 'drum-news')).toMatchObject({ agents: ['painter'], email: true, requireApproval: true, enabled: true });
  });

  it('a proposal it made still waits, and says that the one who asked is gone', async () => {
    const proposal = (id: string, proposedBy: string, state = 'proposed') => put(ALICE, `agents.proposals.${id}`, { id, name: `helper-${id}`, proposed_by: proposedBy, proposed_at: '2026-12-01T00:00:00.000Z', state });
    await proposal('p1', SCOUT);
    await proposal('p2', PAINTER);
    await proposal('p3', SCOUT, 'approved');
    await removeScout();
    expect(await valueOf(ALICE, 'agents.proposals.p1')).toMatchObject({ state: 'proposed', proposed_by: SCOUT, proposer_removed: true });
    expect(await valueOf(ALICE, 'agents.proposals.p2')).not.toHaveProperty('proposer_removed');
    expect(await valueOf(ALICE, 'agents.proposals.p3')).not.toHaveProperty('proposer_removed');
  });

  it('a waiting question about the agent\'s own crew model is closed; one for every agent waits on', async () => {
    const ask = (agentName: string) => fileAsk({ storage, config }, 'alice', { principal: `eco:desk#${ALICE}`, kind: 'app', sub: `eco:desk#${ALICE}` } as never, {
      kind: 'crew-model', target: { key: `crews.llm.${agentName}`, agent: agentName, choice: '{}' }, title: 'the model address', name: agentName || 'all agents',
      change: { field: `crews.llm.${agentName}`, from: null, to: 'model' },
      approval: { approver: 'owner', asks: 'a', why: 'b', approve_scope: 'memory:write', i18n: { key: 'approval_crew_model', vars: {} } },
    } as never);
    for (const name of ['scout', 'painter', '']) expect(await ask(name)).toMatchObject({ ok: true });
    await removeScout();
    expect(Object.fromEntries((await listPublishRequests(storage, ALICE)).map(r => [r.target.agent, r.state])))
      .toEqual({ scout: 'outdated', painter: 'awaiting_owner', '': 'awaiting_owner' });
  });
});

it('a record that cannot be changed is logged, the rest are cleared and the removal is done', async () => {
  const at = '2026-12-01T00:00:00.000Z';
  const key = livingSpendHoldKey('living.week');
  await put(ALICE, key, { spenders: { [SCOUT]: { allowedAt: at } } });
  await setStandingWords({ storage, config }, ALICE, ['publish:public'], ALICE);
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger);
  const list = vi.spyOn(storage, 'listAutomationRecipesByOwner').mockRejectedValue(new Error('the store is away'));
  try {
    await removeScout();
    expect(warn.mock.calls.some(c => JSON.stringify(c).includes('the store is away'))).toBe(true);
  } finally {
    list.mockRestore();
    warn.mockRestore();
  }
  expect(await valueOf(ALICE, key)).toEqual({ spenders: {} });
  expect(Object.keys((await readStanding(storage, ALICE)).given)).toEqual([PAINTER]);
  expect(await storage.getAgent(SCOUT)).toBeNull();
});
