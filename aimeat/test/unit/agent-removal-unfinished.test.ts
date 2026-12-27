/**
 * @file test/unit/agent-removal-unfinished.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A removal of an agent that did not finish, and one that meets another change of the same name
 *   (services/agents/remove-agent.ts, services/agent/removal-entries.ts, clear-removed-agent-grants-once.ts):
 *
 *   - a delete that failed leaves the agent as it was: its key and tokens work, the operator service sweep
 *     still knows its agent, a start of the node and an approval of the name leave it, and the next press
 *     of Remove does the whole removal
 *   - two removals at once: the slower one touches nothing of a new agent of the name
 *   - what a removal could not clear is tried again step by step, and never on what was written since
 *   - the erasure of an account leaves none of its agents in the node's own records
 *   - an agent removed earlier is found also when only a group, a proposal or a request names it
 *
 *   Real SQLite store, real services. The storage rules on both providers are
 *   storage-conformance-agent-removal.test.ts; what a removal clears is agent-grants-removed.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-removal-unfinished.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-22 — After a failed delete the agent lives; the cases that held it signed out are
 *     rewritten (security review portion 31, round 11).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 10).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { DeviceAuthorizationRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { agentGone } from '../../src/auth/agent-alive.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { registerSessionAuth } from '../../src/auth/node-auth.js';
import { authRouter } from '../../src/routes/auth.js';
import { approveDeviceAuth } from '../../src/routes/agents/device-auth-approve.js';
import { approveForOperatorService } from '../../src/routes/agents/device-auth-operator-service.js';
import { runOnceOnlyKeepSteps } from '../../src/server-bootstrap/once-only-keep-steps.js';
import { clearRemovedAgentGrantsOnce } from '../../src/services/agent/clear-removed-agent-grants-once.js';
import { NO_STOPS, bindStopState } from '../../src/services/agent-record/stop-rules.js';
import { STOP_STATE_KEY, changeStopState } from '../../src/services/agent/stop-state.js';
import { removeAgent } from '../../src/services/agents/remove-agent.js';
import { checkDefinition, type AiFunctionRecord } from '../../src/services/ai-functions-record/definition.js';
import { functionRecords, rowFor, upsertRow } from '../../src/services/ai-functions-record/store.js';
import { readMscRoles, updateMscRoles } from '../../src/services/app-record/msc-roles-records.js';
import { ensureChatAgent } from '../../src/services/chat/agent.js';
import { grantCutRefusal } from '../../src/services/mcp/oauth-grant-cut.js';
import { CONNECTORS_KEY } from '../../src/services/connector/registry.js';
import { readGroupFor, startGroupConversation } from '../../src/services/conversation/group-manage.js';
import { listMcpGrants, putMcpGrant } from '../../src/services/mcp-client/grants.js';
import { operatorServiceDecision, type ProvisionAuth } from '../../src/services/operator-services/eligibility.js';
import { readLine } from '../../src/services/operator-services-record/ledger.js';
import { serviceOffForMe } from '../../src/services/operator-services/person-switch.js';
import { sweepOperatorServices } from '../../src/services/operator-services/sweep.js';
import { securityOwner } from '../../src/services/security-incident.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { PLACE_DEFAULT_KEY, applyPlaceDefault } from '../../src/services/agent/place-agent-scopes.js';
import { saverAuthority } from '../../src/services/workflow-authority/trigger-authority.js';
import { activateEngagement, listByWorkspace } from '../../src/services/workspace/engagements.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { logger } from '../../src/utils/logger.js';
import { OPERATOR_SERVICE_PROVISION_SCOPE } from '../../src/utils/scope-coverage.js';

const NODE = 'node-test';
const SYSTEM = `system@${NODE}`;
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const SCOUT = `scout#${ALICE}`;
const AT = '2026-12-01T00:00:00.000Z';

let storage: Storage;
let config: AimeatConfig;
let keys: { publicKey: string; privateKey: string };

const tick = () => new Promise(done => { setTimeout(done, 5); });
async function agent(name = 'scout', publicKey = `pk-${name}-${randomUUID()}`): Promise<void> {
  await tick();
  const now = new Date().toISOString();
  await storage.createAgent({
    name, owner: 'alice', gaii: `${name}#${ALICE}`, publicKey, trustScore: 50, morselBalance: 0,
    capabilities: [], defaultScopes: ['memory:read'], createdAt: now, lastSeen: now, registeredBy: 'alice',
  } as never);
}
const removeScout = () => removeAgent({ storage, config, closeMcpSessions: () => 0 }, { owner: 'alice', principal: 'alice', ownerInPerson: true }, 'scout');
const limit = (tools: string[], serverId = 'srv-1') => putMcpGrant(storage, {
  type: 'aimeat:McpGrant', ownerGhii: ALICE, server: 'tickets', serverId, grantee: SCOUT, tools, expires: null, grantedBy: ALICE, grantedAt: new Date().toISOString(),
});
const limits = async () => (await listMcpGrants(storage, ALICE)).map(g => g.tools);
const giveRole = () => updateMscRoles(storage, 'app-1', cur => ({ ...cur, grants: [{ service: 'mail', role: 'reader', subject: { kind: 'agent' as const, id: SCOUT }, by: BOB, at: AT }] }));
const roles = async () => (await readMscRoles(storage, 'app-1'))!.grants.map(g => g.subject.id);
const freshToken = (sub = SCOUT) => ({ sub, owner: 'alice', roles: ['agent'], iatMs: Date.now(), iat: Math.floor(Date.now() / 1000) }) as never;

/** The delete of the record fails once, as a busy database makes it. */
const deleteFailsOnce = () => vi.spyOn(storage, 'deleteAgent').mockImplementationOnce(async () => { throw new Error('SQLITE_BUSY: database is locked'); });
/** The write of the app's role record fails until the answer is called. */
function rolesFail(): () => void {
  const real = storage.setMemoryIfVersion.bind(storage);
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger);
  const spy = vi.spyOn(storage, 'setMemoryIfVersion').mockImplementation(async (rec, v) => {
    if (rec.key.includes('app-1')) throw new Error('SQLITE_BUSY: database is locked');
    return real(rec, v);
  });
  return () => { spy.mockRestore(); warn.mockRestore(); };
}

beforeAll(async () => {
  setThisNodeId(NODE);
  const k = await generateKeyPair();
  await initNodeKeys(k.publicKey, k.privateKey);
});
beforeEach(async () => {
  bindStopState(NO_STOPS);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', maxAgentScopes: ['*'] } as AimeatConfig;
  registerSessionAuth(storage, config);
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: AT } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT } as never);
  }
  keys = await generateKeyPair();
  await agent('scout', keys.publicKey);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('a removal whose delete failed', () => {
  let server: Server | null = null;
  afterEach(() => { server?.close(); server = null; });
  /** POST /v1/auth/token, signed with the key the agent has always had. */
  async function signIn(): Promise<{ status: number; code?: string; token?: string }> {
    if (!server) {
      const app = express();
      app.use(express.json());
      app.use(authRouter(config, storage));
      server = await new Promise<Server>(done => { const s = app.listen(0, '127.0.0.1', () => done(s)); });
    }
    const timestamp = new Date().toISOString();
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/auth/token`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ gaii: SCOUT, timestamp, signature: await sign(keys.privateKey, SCOUT + timestamp) }),
    });
    const body = await res.json() as { data?: { token?: string }; error?: { code?: string } };
    return { status: res.status, code: body.error?.code, token: body.data?.token };
  }

  it('the agent signs in with its key and its tokens work, before and after; once removed, neither', async () => {
    expect(await signIn()).toMatchObject({ status: 200 });
    await tick();
    deleteFailsOnce();
    await expect(removeScout()).rejects.toThrow(/SQLITE_BUSY/);
    expect(await signIn()).toMatchObject({ status: 200 });
    expect(await agentGone(storage, freshToken())).toBe(false);
    expect((await storage.getAgent(SCOUT))!.publicKey).toBe(keys.publicKey);
    expect(await removeScout()).toMatchObject({ ok: true });
    expect(await signIn()).toMatchObject({ status: 404, code: 'AGENT_NOT_FOUND' });
    expect(await agentGone(storage, freshToken())).toBe(true);
  });

  it('a schedule or a workflow it had saved runs as it until it is removed', async () => {
    deleteFailsOnce();
    await expect(removeScout()).rejects.toThrow(/SQLITE_BUSY/);
    expect(await saverAuthority(storage, { kind: 'agent', id: SCOUT })).toMatchObject({ gone: false });
    expect(await removeScout()).toMatchObject({ ok: true });
    expect(await saverAuthority(storage, { kind: 'agent', id: SCOUT })).toMatchObject({ gone: true, scopes: [] });
  });

  it('the owner still sees it, and pressing Remove again finishes', async () => {
    deleteFailsOnce();
    await expect(removeScout()).rejects.toThrow(/SQLITE_BUSY/);
    expect((await storage.getAgentsByOwner('alice')).map(a => a.name)).toEqual(['scout']);
    expect(await removeScout()).toMatchObject({ ok: true, data: { name: 'scout' } });
    expect(await storage.getAgentsByOwner('alice')).toEqual([]);
  });

  it('the next start of the node leaves every agent as it is', async () => {
    await agent('painter');
    deleteFailsOnce();
    await expect(removeScout()).rejects.toThrow(/SQLITE_BUSY/);
    await runOnceOnlyKeepSteps(storage, config);
    expect((await storage.getAgentsByOwner('alice')).map(a => a.name).sort()).toEqual(['painter', 'scout']);
    expect(await signIn()).toMatchObject({ status: 200 });
  });

  it('the owner approving the name again connects the agent that is there, with the limit the owner gave it', async () => {
    deleteFailsOnce();
    await expect(removeScout()).rejects.toThrow(/SQLITE_BUSY/);
    await limit(['list_issues']);
    const old = (await storage.getAgent(SCOUT))!.createdAt;
    const now = new Date();
    const request = {
      deviceCode: randomUUID(), userCode: randomUUID().slice(0, 9), ownerName: 'alice', agentName: 'scout', status: 'pending',
      createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + 600_000).toISOString(), pollInterval: 5, mode: 'interactive',
    } as DeviceAuthorizationRecord;
    await storage.createDeviceAuth(request);
    expect(await approveDeviceAuth(config, storage, request, 'alice', ['memory:read'], undefined)).toMatchObject({ ok: true, existing: true });
    expect((await storage.getAgent(SCOUT))!.createdAt).toBe(old);
    expect(await limits()).toEqual([['list_issues']]);
    await tick();
    expect(await agentGone(storage, freshToken())).toBe(false);
  });

  it('the person\'s chat goes on with its agent; once it is removed, the chat gets a new one and a connection approved for the old one is told it is gone', async () => {
    const CHAT = (await ensureChatAgent(storage, config, 'alice')).gaii;
    const removeChat = () => removeAgent({ storage, config, closeMcpSessions: () => 0 }, { owner: 'alice', principal: 'alice', ownerInPerson: true }, 'chat');
    await tick();
    const approved = { ms: Date.now(), exact: true };
    await tick();
    deleteFailsOnce();
    await expect(removeChat()).rejects.toThrow(/SQLITE_BUSY/);
    expect(await grantCutRefusal(storage, CHAT, approved)).toMatchObject({ ok: true });
    expect(await ensureChatAgent(storage, config, 'alice')).toMatchObject({ gaii: CHAT, created: false });
    expect(await removeChat()).toMatchObject({ ok: true });
    expect(await ensureChatAgent(storage, config, 'alice')).toMatchObject({ gaii: CHAT, created: true });
    expect(await grantCutRefusal(storage, CHAT, approved)).toMatchObject({ ok: false, refusal: expect.stringContaining('no longer exists') });
    await tick();
    expect(await agentGone(storage, freshToken(CHAT))).toBe(false);
  });
});

describe('an operator service\'s agent whose delete failed once', () => {
  const SVC = 'desk-helper';
  const GAII = `${SVC}#${ALICE}`;
  const CRED = `desk-service#${BOB}`;
  const entry = (over: Record<string, unknown> = {}) => ({
    id: SVC, display_name: 'Desk Helper', description: 'Writes a summary of each desk question for you.',
    credential_agent: 'desk-service', scopes: ['memory:read', 'memory:write'], enabled: true, ...over,
  }) as AimeatConfig['operatorServices'][number];
  const auth: ProvisionAuth = { kind: 'agent', sub: CRED, owner: 'bob', roles: ['agent'], scopes: [OPERATOR_SERVICE_PROVISION_SCOPE] };

  beforeEach(async () => {
    config = { ...config, operatorServices: [entry()] };
    await storage.updateOwner('bob', { roles: ['owner', 'operator'] } as never);
    const at = new Date().toISOString();
    await storage.createAgent({ name: 'desk-service', owner: 'bob', gaii: CRED, publicKey: 'pk-cred', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: auth.scopes, createdAt: at, lastSeen: at } as never);
    const d = await operatorServiceDecision({ storage, config }, { auth, agentName: SVC, ownerName: 'alice', requested: undefined });
    const rec = { deviceCode: randomUUID(), userCode: randomUUID().slice(0, 9), ownerName: 'alice', agentName: SVC, status: 'pending', createdAt: at, expiresAt: new Date(Date.now() + 600_000).toISOString(), pollInterval: 5, mode: 'interactive' } as DeviceAuthorizationRecord;
    await storage.createDeviceAuth(rec);
    expect(await approveForOperatorService(config, storage, d as never, rec, CRED, undefined, {})).toMatchObject({ ok: true });
  });

  it('the operator switched the service off: the next sweep ends the agent', async () => {
    const off = { ...config, operatorServices: [entry({ enabled: false })] };
    deleteFailsOnce();
    expect((await sweepOperatorServices({ storage, config: off }))[0]).toMatchObject({ failed: 1 });
    expect(await storage.getAgent(GAII)).not.toBeNull();
    expect((await sweepOperatorServices({ storage, config: off }))[0]).toMatchObject({ ended: 1, failed: 0 });
    expect(await storage.getAgent(GAII)).toBeNull();
    expect((await readLine(storage, NODE, SVC, 'alice'))?.state).toBe('ended');
  });

  it('the person switched it off: the next sweep ends the agent and the service stays off', async () => {
    deleteFailsOnce();
    await expect(serviceOffForMe({ storage, config, closeMcpSessions: () => 0 }, 'alice', SVC)).rejects.toThrow(/SQLITE_BUSY/);
    expect((await sweepOperatorServices({ storage, config }))[0]).toMatchObject({ ended: 1, failed: 0 });
    expect(await storage.getAgent(GAII)).toBeNull();
    expect((await readLine(storage, NODE, SVC, 'alice'))?.state).toBe('removed');
  });
});

describe('two removals of one agent at the same time', () => {
  /** Hold the first removal inside one of its steps while `meanwhile` runs. */
  async function heldWhile(meanwhile: () => Promise<void>): Promise<Awaited<ReturnType<typeof removeScout>>> {
    let release!: () => void;
    const held = new Promise<void>(r => { release = r; });
    const real = storage.listCapabilities.bind(storage);
    let n = 0;
    vi.spyOn(storage, 'listCapabilities').mockImplementation(async o => { if (++n === 1) await held; return real(o); });
    const slow = removeScout();
    await vi.waitFor(() => expect(n).toBe(1));
    await meanwhile();
    release();
    return slow;
  }

  it('the slower one leaves the new agent of the name, its limit and its schedule, and answers that the old one is gone', async () => {
    const at = new Date().toISOString();
    let made = '';
    const slow = await heldWhile(async () => {
      // The record went already, so a second press finds no such agent.
      expect(await removeScout()).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
      await agent('scout');
      made = (await storage.getAgent(SCOUT))!.createdAt;
      await limit(['list_issues']);
      await storage.createScheduledJob({ id: 'job-1', name: 'morning', type: 'agent_task', agentGaii: SCOUT, ownerScope: ALICE, createdBy: ALICE, enabled: true, cron: '0 6 * * *', config: {}, createdAt: at, updatedAt: at } as never);
    });
    expect(slow).toMatchObject({ ok: true, data: { name: 'scout', schedules_turned_off: [] } });
    expect((await storage.getAgent(SCOUT))?.createdAt).toBe(made);
    expect(await agentGone(storage, freshToken())).toBe(false);
    expect(await limits()).toEqual([['list_issues']]);
    expect((await storage.getScheduledJob('job-1'))?.enabled).toBe(true);
  });

  it('both on the same agent: it goes, and both say so', async () => {
    await limit(['list_issues']);
    const both = await Promise.all([removeScout(), removeScout()]);
    expect(both.map(r => r.ok)).toEqual([true, true]);
    expect(await storage.getAgent(SCOUT)).toBeNull();
    expect(await limits()).toEqual([]);
  });

  it('one that starts when the agent it read is replaced already removes nothing', async () => {
    const real = storage.getAgentsByOwner.bind(storage);
    vi.spyOn(storage, 'getAgentsByOwner').mockImplementationOnce(async owner => {
      const read = await real(owner);
      await storage.deleteAgent(SCOUT);
      await agent('scout');
      await storage.createSession({ sessionId: 's-new', gaii: SCOUT, owner: 'alice', issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() } as never);
      return read;
    });
    expect(await removeScout()).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(await storage.getAgent(SCOUT)).not.toBeNull();
    expect(await agentGone(storage, freshToken())).toBe(false);
    expect(await storage.isSessionRevoked('s-new')).toBe(false);
  });
});

describe('what a removal could not clear', () => {
  /** A removal that could not take the role back, once the start step has run its one time. */
  async function removedWithRoleLeft(): Promise<void> {
    await clearRemovedAgentGrantsOnce(storage, config);
    await giveRole();
    const restore = rolesFail();
    expect(await removeScout()).toMatchObject({ ok: true });
    restore();
    expect(await roles()).toEqual([SCOUT]);
  }

  it('is cleared alone at the next start: an MCP limit the owner wrote for the next scout stays', async () => {
    await limit(['old_tool']);
    await removedWithRoleLeft();
    expect(await limits()).toEqual([]);
    await tick();
    await limit(['list_issues']);
    const read = vi.spyOn(storage, 'listCapabilities');
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [SCOUT] });
    expect(read).not.toHaveBeenCalled();
    expect(await roles()).toEqual([]);
    expect(await limits()).toEqual([['list_issues']]);
  });

  it('when it is the MCP limits: the ones from before the removal go, one written since stays', async () => {
    await clearRemovedAgentGrantsOnce(storage, config);
    await limit(['old_tool']);
    vi.spyOn(logger, 'warn').mockImplementation(() => logger);
    const spy = vi.spyOn(storage, 'bulkDeleteMemory').mockRejectedValueOnce(new Error('SQLITE_BUSY: database is locked'));
    expect(await removeScout()).toMatchObject({ ok: true });
    spy.mockRestore();
    expect(await limits()).toEqual([['old_tool']]);
    await tick();
    await limit(['list_issues'], 'srv-2');
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [SCOUT] });
    expect(await limits()).toEqual([['list_issues']]);
  });

  it('when it is an AI function or a workspace: a version shared and a place given since stay', async () => {
    await clearRemovedAgentGrantsOnce(storage, config);
    const r = checkDefinition({ name: 'sum', version: '1.0.0', title: 'T', summary: 'S', prompt: 'x', input: { type: 'object' }, output: { type: 'object' } });
    if (!r.ok) throw new Error(r.message);
    const def = { ...r.value, visibility: { ...r.value.visibility, grants: [SCOUT] } };
    const version = (v: string, publishedAt: string) => ({ version: v, def: { ...def, version: v }, publishedAt, publishedBy: BOB });
    const put = (versions: unknown[]) => functionRecords(storage).put(BOB, 'sum', { spec: 'aimeat.ai-function/v1', name: 'sum', ownerGhii: BOB, current: '1.0.0', versions, createdAt: AT, updatedAt: AT } as AiFunctionRecord);
    await put([version('1.0.0', AT)]);
    await upsertRow(storage, rowFor('bob', BOB, def, { visibility: 'private', status: 'active', now: AT }));
    const place = { orgId: 'org-1', contract: 'intake', by: 'alice', agentGaii: SCOUT };
    await activateEngagement(storage, NODE, { ...place, ws: 'ws-old' });

    vi.spyOn(logger, 'warn').mockImplementation(() => logger);
    const functions = vi.spyOn(storage, 'listCapabilities').mockRejectedValueOnce(new Error('the store is away'));
    const realList = storage.listMemory.bind(storage);
    const places = vi.spyOn(storage, 'listMemory').mockImplementation(async (o, q) => {
      if (q?.prefix === 'wsengage.') throw new Error('the store is away');
      return realList(o, q);
    });
    expect(await removeScout()).toMatchObject({ ok: true });
    functions.mockRestore(); places.mockRestore();
    await tick();
    await put([version('1.1.0', new Date().toISOString()), version('1.0.0', AT)]);
    await activateEngagement(storage, NODE, { ...place, ws: 'ws-new' });

    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [SCOUT] });
    expect((await functionRecords(storage).get(BOB, 'sum'))!.versions.map(v => [v.version, v.def.visibility?.grants])).toEqual([['1.1.0', [SCOUT]], ['1.0.0', []]]);
    expect(await listByWorkspace(storage, 'org-1', 'ws-old')).toEqual([]);
    expect((await listByWorkspace(storage, 'org-1', 'ws-new')).map(e => e.agent)).toEqual([SCOUT]);
  });

  it('is finished by the erasure of the account, and no record of the node names the account\'s agents after it', async () => {
    await agent('painter');
    await agent('keeper');
    await removedWithRoleLeft();
    await applyPlaceDefault(storage, { ...config, siteLinks: { ...config.siteLinks, purchasePlan: 'https://node.test/plan' } } as AimeatConfig, `painter#${ALICE}`, ['memory:read']);
    await changeStopState({ storage, config }, () => ({
      places: { 'org-1': { at: AT, by: `keeper#${ALICE}`, incident: 'w' } }, node: { at: AT, by: BOB, incident: 'x', except: [`painter#${ALICE}`, `helper#${BOB}`] },
      owners: { alice: { at: AT, by: ALICE, incident: 'y', agents: [`keeper#${ALICE}`] }, bob: { at: AT, by: BOB, incident: 'z', agents: [`helper#${BOB}`] } },
    }));
    const SECURITY = securityOwner(NODE);
    const naming = async (word: string) => [...await storage.listMemory(SYSTEM), ...(await storage.listMemory(SECURITY)).filter(r => r.key === STOP_STATE_KEY)].filter(r => JSON.stringify([r.key, r.value]).includes(word)).map(r => r.key).sort();
    expect(await naming(`#${ALICE}`)).toEqual(expect.arrayContaining([PLACE_DEFAULT_KEY, STOP_STATE_KEY, 'agents.removed.left-behind']));

    await eraseOwner(storage, NODE, 'alice', config);
    // The register of data subject requests says that the erasure was done, by duty.
    expect((await naming('alice')).filter(key => key !== 'compliance.requests')).toEqual([]);
    expect(await roles()).toEqual([]);
    // The other person's stop and the stop of the place still hold.
    const stops = (await storage.getMemory(SECURITY, STOP_STATE_KEY))!.value as { places: Record<string, { by: string; incident: string }> };
    expect(stops).toMatchObject({ node: { by: BOB, except: [`helper#${BOB}`] }, owners: { bob: { agents: [`helper#${BOB}`] } }, places: { 'org-1': { incident: 'w' } } });
    expect(stops.places['org-1']!.by).toBeTruthy();
  });
});

describe('an agent removed before the removal cleared what names it', () => {
  it('is found by a group conversation alone, and a new scout does not read the group', async () => {
    const started = await startGroupConversation({ storage, config, peers: new Map() } as never, { actor: ALICE, members: [SCOUT, BOB], subject: 'Salaries', body: 'hello' });
    const id = (started as { conversation: { id: string } }).conversation.id;
    await storage.deleteAgent(SCOUT);
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [SCOUT] });
    await agent('scout');
    expect(await readGroupFor({ storage }, id, SCOUT, false)).toBeNull();
    expect(await storage.getConversation(id)).toMatchObject({ participants: [ALICE], invited: [BOB] });
  });

  it('a group\'s agent of another node, a live one, an app and a person keep their places', async () => {
    await agent('painter');
    const stay = [ALICE, BOB, `painter#${ALICE}`, 'scout#carol@other-node', `scout#${ALICE}.example`, `eco:news#${ALICE}`];
    await storage.createConversation({ id: 'g1', kind: 'group', subject: 'x', participants: stay, createdBy: `scout#${BOB}`, invited: [`helper#${BOB}`], createdAt: AT, updatedAt: AT } as never);
    expect((await clearRemovedAgentGrantsOnce(storage, config))!.cleared.sort()).toEqual([`helper#${BOB}`, `scout#${BOB}`]);
    const now = (await storage.getConversation('g1'))!;
    expect(now.participants).toEqual(stay);
    expect(now.invited ?? []).toEqual([]);
  });

  it('is found by a proposal it made: the proposal says that the one who asked is gone', async () => {
    const key = 'agents.proposals.p-1';
    const put = (id: string, by: string) => storage.setMemory({ key: id, ownerGaii: ALICE, value: { id: id.slice(17), name: 'helper', state: 'proposed', proposed_by: by, proposed_at: AT }, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT } as never);
    await put(key, SCOUT);
    await put('agents.proposals.p-2', ALICE);
    await storage.deleteAgent(SCOUT);
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [SCOUT] });
    expect((await storage.getMemory(ALICE, key))!.value).toMatchObject({ proposer_removed: true });
    expect((await storage.getMemory(ALICE, 'agents.proposals.p-2'))!.value).not.toHaveProperty('proposer_removed');
  });

  it('is found by the connector it was on and by a recipe that starts it, not by the name a connector waits for', async () => {
    const connector = { id: 'c1', given_name: 'Desk', reported_name: 'desk', first_seen: AT, last_seen: AT, run_modes: null, agents: ['scout'] };
    await storage.setMemory({ key: CONNECTORS_KEY, ownerGaii: ALICE, value: { connectors: [connector], wanted: { helper: 'c1' } }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT } as never);
    const recipe = { id: 'r1', owner: 'bob', app: 'news', trigger: { kind: 'data-published', keyGlob: 'news.*' }, agents: ['scout'], organism: null, email: true, requireApproval: true, enabled: true, createdAt: AT, updatedAt: AT };
    await storage.upsertAutomationRecipe(recipe as never);
    await storage.deleteAgent(SCOUT);
    expect((await clearRemovedAgentGrantsOnce(storage, config))!.cleared.sort()).toEqual([SCOUT, `scout#${BOB}`]);
    expect((await storage.getMemory(ALICE, CONNECTORS_KEY))!.value).toMatchObject({ connectors: [{ agents: [] }], wanted: { helper: 'c1' } });
    expect((await storage.listAutomationRecipesByOwner('bob'))[0]!.agents).toEqual([]);
  });

  it('a workspace it was put to work in names it, and so does an agent the owner has still to connect: neither is touched', async () => {
    await activateEngagement(storage, NODE, { orgId: 'org-1', ws: 'ws-1', agentGaii: `helper#${ALICE}`, contract: 'intake', by: 'alice' });
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [] });
    expect((await listByWorkspace(storage, 'org-1', 'ws-1')).map(e => e.agent)).toEqual([`helper#${ALICE}`]);
  });
});
