/**
 * @file test/unit/agent-grants-races.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What clearing the grants of a removed agent must NOT do (services/agent/internal/forget-agent-grants.ts,
 *   clear-removed-agent-grants-once.ts), and what it does when something else happens at the same moment:
 *
 *   - the start step keeps the entries of every identity that acts here without an agent record (a scoped
 *     access token, an app, an outside app, another node's agent) and of a name with no agent yet. An
 *     MCP grant only narrows, so removing one of a live identity lets it call every tool
 *   - a write that failed is tried again at the next start
 *   - a change somebody else makes meanwhile (a group's members, a recipe's switch) stays
 *   - the agent's record and credentials end before its entries go
 *
 *   What the clearing takes away is agent-grants-removed.test.ts. Real SQLite store, real services.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-grants-races.test.ts
 * @version-history
 *   2026-12-26 — A limit written while the clean-up runs stays (security review portion 77).
 *   2026-12-22 — The start step beside another process, and a group the agent had left (security review
 *     portion 31, round 12).
 *   2026-12-22 — The record goes before the entries, not after them: the two cases on the order say so
 *     (security review portion 31, round 11).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 9).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { agentGone } from '../../src/auth/agent-alive.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { logger } from '../../src/utils/logger.js';
import { clearRemovedAgentGrantsOnce } from '../../src/services/agent/clear-removed-agent-grants-once.js';
import { agentRefusalsKey, flushAgentRefusals, initAgentRefusals, noteAgentRefusal } from '../../src/services/agent-record/refusals.js';
import { removeAgent } from '../../src/services/agents/remove-agent.js';
import { resolvePat } from '../../src/services/owner/access-token.js';
import { hashToken } from '../../src/services/owner/session.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { allowCompanyPageWriter, companyPageWriteRefusal } from '../../src/services/company/company-page-key.js';
import { readMscRoles, updateMscRoles } from '../../src/services/app-record/msc-roles-records.js';
import { listMcpGrants, NS_MCP_GRANT, putMcpGrant, removeMcpGrantsForAccount, removeMcpGrantsOfGrantee, resolveMcpAccess } from '../../src/services/mcp-client/grants.js';
import { answerGroupInvitation, changeGroupMembers, leaveGroupConversation } from '../../src/services/conversation/group-manage.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import { NO_STOPS, bindStopState } from '../../src/services/agent-record/stop-rules.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const CAROL = `carol@${NODE}`;
const SCOUT = `scout#${ALICE}`;
/** As routes/access-tokens.ts builds it: `apptester-` and the first eight characters of the token's id. */
const TOKEN = `apptester-0a1b2c3d#${ALICE}`;
const RAW = 'aimeat_pat_of_this_test';
const AT = '2026-12-01T00:00:00.000Z';

let storage: Storage;
let config: AimeatConfig;

async function agent(name: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.createAgent({
    name, owner: 'alice', gaii: `${name}#${ALICE}`, publicKey: `pk-${name}`, trustScore: 50, morselBalance: 0,
    capabilities: [], defaultScopes: [], createdAt: now, lastSeen: now, registeredBy: 'alice',
  } as never);
}
const removeScout = (closeMcpSessions: () => number = () => 0) =>
  removeAgent({ storage, config, closeMcpSessions }, { owner: 'alice', principal: 'alice', ownerInPerson: true }, 'scout');
const limit = (grantee: string, tools: string[] = ['list_issues']) => putMcpGrant(storage, {
  type: 'aimeat:McpGrant', ownerGhii: ALICE, server: 'tickets', serverId: 'srv-1', grantee, tools, expires: null, grantedBy: ALICE, grantedAt: AT,
});
const limited = async () => (await listMcpGrants(storage, ALICE)).map(g => g.grantee).sort();
const role = (id: string) => ({ service: 'mail', role: 'reader', subject: { kind: 'agent' as const, id }, by: BOB, at: AT });
const giveRoles = (...ids: string[]) => updateMscRoles(storage, 'app-1', cur => ({ ...cur, grants: ids.map(role) }));
const roles = async () => (await readMscRoles(storage, 'app-1'))!.grants.map(g => g.subject.id).sort();
const ctx = () => ({ storage, config }) as never;
async function group(id: string, over: Record<string, unknown> = {}): Promise<void> {
  await storage.createConversation({ id, kind: 'group', subject: id, participants: [ALICE, SCOUT, BOB, CAROL], createdBy: ALICE, invited: [], createdAt: AT, updatedAt: AT, ...over } as never);
}
const members = async (id: string) => (await storage.getConversation(id))!.participants;

beforeEach(async () => {
  setThisNodeId(NODE);
  bindStopState(NO_STOPS);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  for (const name of ['alice', 'bob', 'carol']) {
    await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: AT } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT } as never);
  }
  await agent('scout');
});

describe('the start step and the identities that act here without an agent record', () => {
  const token = (over: Record<string, unknown> = {}) => storage.createPat({
    id: '0a1b2c3d-0000-4000-8000-000000000000', tokenHash: hashToken(RAW), label: 'my own AI', owner: 'alice', scopes: ['mcp:use', 'storage:write'],
    grantOwner: false, grantOperator: false, readOwnerData: false, gaii: TOKEN, createdAt: new Date().toISOString(), expiresAt: null, lastUsedAt: null, revoked: false, parentId: null, ...over,
  } as never);
  const server = { id: 'srv-1', slug: 'tickets', ownerGhii: ALICE, toolCache: [{ name: 'list_issues' }, { name: 'delete_issue' }] } as never;
  const ask = async (tool: string) => {
    const pat = (await resolvePat(storage, RAW))!;
    return resolveMcpAccess({ storage, server, grantee: pat.sub, tool, scopes: pat.scopes });
  };

  it('a scoped access token: the MCP limit of a live one holds, with a role and a company page beside it', async () => {
    await token();
    await limit(TOKEN);
    await giveRoles(TOKEN);
    const made = await createCompany(storage, ALICE, { name: 'Alice Salon' } as never) as unknown as { id?: string; company?: { id: string } };
    const id = made.id ?? made.company!.id;
    await allowCompanyPageWriter({ storage, config }, ALICE, id, TOKEN, 'req-1');
    const page = () => companyPageWriteRefusal({ storage, config }, ALICE, id, { requester: { principal: TOKEN, kind: 'agent', sub: TOKEN } as never, inPerson: false, writesCompany: false });
    expect(await ask('delete_issue')).toMatchObject({ allowed: false, code: 'TOOL_NOT_GRANTED' });

    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [] });
    expect(await ask('delete_issue')).toMatchObject({ allowed: false, code: 'TOOL_NOT_GRANTED' });
    expect(await ask('list_issues')).toMatchObject({ allowed: true });
    expect(await page()).toBeNull();
    expect(await roles()).toEqual([TOKEN]);
  });

  it('a revoked and an expired access token never act again, and their entries stay as they are', async () => {
    await token({ expiresAt: AT });
    await limit(TOKEN);
    await giveRoles(TOKEN);
    expect(await resolvePat(storage, RAW)).toBeNull();
    await storage.revokePat('0a1b2c3d-0000-4000-8000-000000000000', 'alice');
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [] });
    expect(await limited()).toEqual([TOKEN]);
    expect(await roles()).toEqual([TOKEN]);
  });

  it('every other kind of identity keeps its MCP limit and its role', async () => {
    const kinds = {
      'the owner': ALICE,
      'an outside app': `eco:shop#${ALICE}`,
      'an agent of another node': 'reader#alice@other-node',
      'an agent of a node whose id continues this one': `reader#alice@${NODE}.example`,
      'the shared anonymous agent': `shared#anonymous@${NODE}`,
      'an agent that exists, an operator service agent and a relay agent among them': SCOUT,
      'a name that is no agent name': `Not.An.Agent#${ALICE}`,
    };
    for (const id of Object.values(kinds)) await limit(id);
    await limit('*');
    await limit('app:alice/shop.html');
    await giveRoles(...Object.values(kinds));
    const [grants, held] = [await limited(), await roles()];
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [] });
    expect(await limited()).toEqual(grants);
    expect(await roles()).toEqual(held);
  });

  it('an MCP limit written before its agent connects stays: an enrolment, a proposal or a required agent still to come', async () => {
    await limit(`helper#${ALICE}`);
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [] });
    await agent('helper');
    expect(await resolveMcpAccess({ storage, server, grantee: `helper#${ALICE}`, tool: 'delete_issue', scopes: ['mcp:use'] })).toMatchObject({ allowed: false, code: 'TOOL_NOT_GRANTED' });
  });

  it('a removed agent beside them is still cleared', async () => {
    await token();
    for (const id of [TOKEN, SCOUT]) await limit(id);
    await giveRoles(TOKEN, SCOUT);
    await storage.deleteAgent(SCOUT);
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [SCOUT] });
    expect(await limited()).toEqual([TOKEN]);
    expect(await roles()).toEqual([TOKEN]);
  });
});

describe('a record that could not be written', () => {
  const failing = () => {
    const real = storage.setMemoryIfVersion.bind(storage);
    vi.spyOn(logger, 'warn').mockImplementation(() => logger);
    return vi.spyOn(storage, 'setMemoryIfVersion').mockImplementation(async (rec, v) => {
      if (rec.key.includes('app-1')) throw new Error('SQLITE_BUSY: database is locked');
      return real(rec, v);
    });
  };

  it('at the start: the rest is cleared, the step says so, and the next start clears what was left', async () => {
    await giveRoles(SCOUT);
    await limit(SCOUT);
    await storage.deleteAgent(SCOUT);
    const spy = failing();
    await expect(clearRemovedAgentGrantsOnce(storage, config)).rejects.toThrow(/service roles/);
    expect(await limited()).toEqual([]);
    // Still away at the second start: it fails once, and does not run again within that start.
    spy.mockClear();
    await expect(clearRemovedAgentGrantsOnce(storage, config)).rejects.toThrow(/service roles/);
    expect(spy.mock.calls.filter(([rec]) => rec.key.includes('app-1'))).toHaveLength(1);
    spy.mockRestore(); vi.mocked(logger.warn).mockRestore();

    expect(await roles()).toEqual([SCOUT]);
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [SCOUT] });
    expect(await roles()).toEqual([]);
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toBeNull();
  });

  it('at a waiting question: a request that could not be closed is closed at the next start', async () => {
    const made = await createCompany(storage, ALICE, { name: 'Alice Salon' } as never) as unknown as { id?: string; company?: { id: string } };
    const id = made.id ?? made.company!.id;
    const writer = { requester: { principal: SCOUT, kind: 'agent', sub: SCOUT } as never, inPerson: false, writesCompany: false };
    expect(await companyPageWriteRefusal({ storage, config }, ALICE, id, writer)).not.toBeNull();
    const waiting = async () => (await listPublishRequests(storage, ALICE)).filter(r => r.state === 'awaiting_owner').length;
    expect(await waiting()).toBe(1);
    await storage.deleteAgent(SCOUT);
    vi.spyOn(logger, 'warn').mockImplementation(() => logger);
    const real = storage.listMemory.bind(storage);
    const spy = vi.spyOn(storage, 'listMemory').mockImplementation(async (ns, opts) => {
      if (String(opts?.prefix ?? '').startsWith('publish.requests')) throw new Error('the store is away');
      return real(ns, opts);
    });
    await expect(clearRemovedAgentGrantsOnce(storage, config)).rejects.toThrow(/company pages/);
    spy.mockRestore(); vi.mocked(logger.warn).mockRestore();
    // The first run took the agent off the company's list, so no record names it; the step still knows it.
    expect(await waiting()).toBe(1);
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [SCOUT] });
    expect(await waiting()).toBe(0);
  });

  it('a name taken again before the next start keeps what it has: nothing says which agent it was given to', async () => {
    await clearRemovedAgentGrantsOnce(storage, config);
    await giveRoles(SCOUT);
    const spy = failing();
    await removeScout();
    spy.mockRestore(); vi.mocked(logger.warn).mockRestore();
    await agent('scout');
    await limit(SCOUT);
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [] });
    expect(await limited()).toEqual([SCOUT]);
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toBeNull();
  });

  it('at an ordinary removal after the step ran: the agent goes, and the next start clears what was left', async () => {
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [] });
    await giveRoles(SCOUT);
    const spy = failing();
    expect(await removeScout()).toMatchObject({ ok: true });
    spy.mockRestore(); vi.mocked(logger.warn).mockRestore();
    expect(await storage.getAgent(SCOUT)).toBeNull();
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [SCOUT] });
    expect(await roles()).toEqual([]);
  });
});

describe('the removal beside a change somebody else makes', () => {
  it('the manager takes bob out of forty groups while scout is removed: bob stays out of each, and scout is out', async () => {
    for (let i = 0; i < 40; i++) await group(`g${i}`);
    const gone = removeScout();
    for (let i = 39; i >= 0; i--) {
      expect(await changeGroupMembers(ctx(), { actor: ALICE, conversationId: `g${i}`, remove: [BOB] })).toMatchObject({ ok: true });
    }
    expect(await gone).toMatchObject({ ok: true });
    for (let i = 0; i < 40; i++) expect(await members(`g${i}`)).toEqual([ALICE, CAROL]);
  });

  it('bob taken out between the read of the groups and their writes stays out', async () => {
    for (const id of ['g0', 'g1', 'g2']) await group(id);
    const real = storage.changeConversation.bind(storage);
    let done = false;
    const spy = vi.spyOn(storage, 'changeConversation').mockImplementation(async (id, ...rest) => {
      if (!done) {
        done = true;
        for (const g of ['g0', 'g1', 'g2']) await changeGroupMembers(ctx(), { actor: ALICE, conversationId: g, remove: [BOB] });
      }
      return real(id, ...rest);
    });
    await removeScout();
    spy.mockRestore();
    expect(done).toBe(true);
    for (const id of ['g0', 'g1', 'g2']) expect(await members(id)).toEqual([ALICE, CAROL]);
  });

  it('two changes of one group at the same moment are both kept: remove, leave and accept', async () => {
    await storage.createOwner({ name: 'dave', displayName: 'dave', publicKey: 'pk-dave', roles: ['owner'], createdAt: AT } as never);
    const DAVE = `dave@${NODE}`;
    for (let i = 0; i < 20; i++) {
      await group(`g${i}`, { invited: [DAVE] });
      const out = await Promise.all([
        changeGroupMembers(ctx(), { actor: ALICE, conversationId: `g${i}`, remove: [BOB] }),
        leaveGroupConversation(ctx(), { actor: CAROL, conversationId: `g${i}` }),
        answerGroupInvitation(ctx(), { actor: DAVE, conversationId: `g${i}`, accept: true }),
      ]);
      expect(out.every(r => r.ok)).toBe(true);
      expect((await members(`g${i}`)).sort()).toEqual([ALICE, DAVE, SCOUT].sort());
      expect((await storage.getConversation(`g${i}`))!.invited ?? []).toEqual([]);
    }
  });

  it('a group the agent opened is its owner\'s from then on', async () => {
    await group('g0', { createdBy: SCOUT });
    await removeScout();
    expect(await storage.getConversation('g0')).toMatchObject({ createdBy: ALICE, participants: [ALICE, BOB, CAROL] });
  });

  it('and one it opened and then left, with its owner or another agent of theirs still in it; another\'s group stays another\'s', async () => {
    await agent('helper');
    await group('g1', { createdBy: SCOUT });
    await group('g2', { createdBy: SCOUT, participants: [BOB, CAROL, SCOUT, `helper#${ALICE}`] });
    await group('g3', { createdBy: BOB });
    for (const id of ['g1', 'g2', 'g3']) await leaveGroupConversation(ctx(), { actor: SCOUT, conversationId: id });
    expect((await storage.getConversation('g1'))!.createdBy).toBe(SCOUT);
    await removeScout();
    expect(await storage.getConversation('g1')).toMatchObject({ createdBy: ALICE, participants: [ALICE, BOB, CAROL] });
    expect(await storage.getConversation('g2')).toMatchObject({ createdBy: ALICE, participants: [BOB, CAROL, `helper#${ALICE}`] });
    expect(await storage.getConversation('g3')).toMatchObject({ createdBy: BOB, participants: [ALICE, BOB, CAROL] });
  });

  it('and one where only an outside app of its owner is left beside the others', async () => {
    const shop = `eco:shop#${ALICE}`;
    await storage.createEcosystemApp({ app: 'shop', owner: 'alice', geai: shop, displayName: 'shop', publicKey: 'pk-shop', scopes: [], status: 'active', morselBalance: 0, createdAt: AT, updatedAt: AT, approvedAt: AT, lastSeen: AT } as never);
    await group('g4', { createdBy: SCOUT, participants: [BOB, SCOUT, shop] });
    await leaveGroupConversation(ctx(), { actor: SCOUT, conversationId: 'g4' });
    await removeScout();
    expect(await storage.getConversation('g4')).toMatchObject({ createdBy: ALICE, participants: [BOB, shop] });
  });

  it('an owner who is a member, or has an open invitation, is a member once and not invited any more', async () => {
    await storage.createConversation({ id: 'h0', kind: 'group', subject: 'h0', participants: [BOB, SCOUT], createdBy: BOB, invited: [ALICE, SCOUT], createdAt: AT, updatedAt: AT } as never);
    await storage.createConversation({ id: 'h1', kind: 'group', subject: 'h1', participants: [BOB], createdBy: BOB, invited: [ALICE, SCOUT], createdAt: AT, updatedAt: AT } as never);
    await removeScout();
    const [taken, waiting] = [(await storage.getConversation('h0'))!, (await storage.getConversation('h1'))!];
    expect([taken.participants, taken.invited ?? []]).toEqual([[BOB, ALICE], []]);
    expect([waiting.participants, waiting.invited ?? []]).toEqual([[BOB], [ALICE]]);
  });

  it('a recipe the owner turns off while scout is removed stays off, and scout is out of both', async () => {
    const recipe = { owner: 'alice', trigger: { kind: 'data-published', keyGlob: 'news.*' }, agents: ['scout', 'painter'], organism: null, email: true, requireApproval: true, enabled: true, createdAt: AT, updatedAt: AT };
    const apps = ['a-one', 'drum-news'];
    for (const app of apps) await storage.upsertAutomationRecipe({ ...recipe, id: app, app } as never);
    let turnedOff = false;
    const off = async () => {
      turnedOff = true;
      for (const app of apps) await storage.upsertAutomationRecipe({ ...(await storage.getAutomationRecipe('alice', app))!, enabled: false });
    };
    // Between the read of the recipes and the write, when the clearing reads them first; after it otherwise.
    const real = storage.listAutomationRecipesByOwner.bind(storage);
    const spy = vi.spyOn(storage, 'listAutomationRecipesByOwner').mockImplementation(async (o) => {
      const read = await real(o);
      await off();
      return read;
    });
    await removeScout();
    spy.mockRestore();
    if (!turnedOff) await off();
    for (const app of apps) expect(await storage.getAutomationRecipe('alice', app)).toMatchObject({ enabled: false, agents: ['painter'], email: true });
  });
});

describe('the first start of one process beside another process', () => {
  const LEFT = 'agents.removed.left-behind';
  const entries = async () => (((await storage.getMemory(`system@${NODE}`, LEFT))?.value as { agents?: { steps: string[] }[] } | undefined)?.agents ?? []);
  /** Another process on the same database: `over` replaces some of its storage calls. */
  const process2 = (over: Record<string, unknown>): Storage => new Proxy(storage as object, {
    get(t, p) {
      if (typeof p === 'string' && p in over) return over[p];
      const v = Reflect.get(t, p, t) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  }) as Storage;

  it('an agent the owner makes again under the name meanwhile keeps the limit on its tools', async () => {
    await group('trip', { participants: [BOB, SCOUT], createdBy: BOB });
    await storage.deleteAgent(SCOUT);
    let made = false;
    await clearRemovedAgentGrantsOnce(process2({
      getAgent: async (gaii: string) => {
        const before = await storage.getAgent(gaii);
        if (gaii === SCOUT && !made) { made = true; await agent('scout'); await limit(SCOUT); }
        return before;
      },
    }), config);
    expect(await limited()).toEqual([SCOUT]);
  });

  it('the entry of a removal that runs there keeps its open steps when a write fails here', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => logger);
    await limit(SCOUT);
    await giveRoles(SCOUT);
    let go!: () => void, deleted!: () => void;
    const held = new Promise<void>(r => { go = r; }), gone = new Promise<void>(r => { deleted = r; });
    const real = storage.revokeSessionsByGaii.bind(storage);
    vi.spyOn(storage, 'revokeSessionsByGaii').mockImplementationOnce(async (...a) => { deleted(); await held; return real(...a); });
    let removing: Promise<unknown> | undefined;
    await expect(clearRemovedAgentGrantsOnce(process2({
      getMemory: async (owner: string, key: string) => {
        const read = await storage.getMemory(owner, key);
        // The list was read before the removal there began.
        if (key === LEFT && !removing) { removing = removeScout(); await gone; }
        return read;
      },
      setMemoryIfVersion: async (r: { key: string }, v: number) => {
        if (r.key.includes('app-1')) throw new Error('SQLITE_BUSY: database is locked');
        return storage.setMemoryIfVersion(r as never, v);
      },
    }), config)).rejects.toThrow(/service roles/);
    expect(Math.max(...(await entries()).map(e => e.steps.length))).toBeGreaterThan(10);
    go();
    await removing;
    await clearRemovedAgentGrantsOnce(storage, config);
    expect([await entries(), await roles(), await limited()]).toEqual([[], [], []]);
    vi.restoreAllMocks();
  });
});

describe('what else is and is not taken', () => {
  it('only scout goes: names that look like it keep their MCP limit, one on a node whose id continues this one too', async () => {
    const others = [`scout2#${ALICE}`, `my-scout#${ALICE}`, `scout#alice2@${NODE}`, `scout#alice@${NODE}.example`, 'scout#alice@other-node', `eco:scout#${ALICE}`, `scout#bob@${NODE}`];
    for (const id of [SCOUT, ...others]) await limit(id);
    await giveRoles(SCOUT, ...others);
    await removeScout();
    expect(await limited()).toEqual([...others].sort());
    expect(await roles()).toEqual([...others].sort());
  });
});

describe('the order of a removal', () => {
  it('the record and the credentials end before the entries go (what holds the name until then is agent-removal-entry.test.ts)', async () => {
    await limit(SCOUT);
    // An MCP OAuth access token carries no session row, so only the agent's record can end it.
    const verified = { sub: SCOUT, owner: 'alice', roles: ['agent'], iatMs: Date.now(), iat: Math.floor(Date.now() / 1000) } as never;
    await new Promise(done => { setTimeout(done, 5); });
    expect(await agentGone(storage, verified)).toBe(false);
    let closed = false;
    const seen: unknown[] = [];
    const real = storage.listCapabilities.bind(storage);
    const spy = vi.spyOn(storage, 'listCapabilities').mockImplementation(async (o) => {
      seen.push({ gone: await agentGone(storage, verified), closed, nameTaken: !!await storage.getAgent(SCOUT), limit: await limited() });
      return real(o);
    });
    expect(await removeScout(() => { closed = true; return 1; })).toMatchObject({ ok: true, data: { mcp_sessions_closed: 1 } });
    spy.mockRestore();
    expect(seen).toEqual([{ gone: true, closed: true, nameTaken: false, limit: [SCOUT] }]);
    expect(await limited()).toEqual([]);
  });

  it('a refusal of the agent still waiting to be written is not stored after its record of refusals went', async () => {
    initAgentRefusals(storage);
    const refused = () => noteAgentRefusal({ sub: SCOUT, roles: ['agent'] }, ['agent:write'], false, 'PATCH /v1/agents/:name/tags');
    refused();
    await flushAgentRefusals();
    const stored = async () => (await storage.listMemory(ALICE)).filter(r => r.key === agentRefusalsKey('scout')).length;
    expect(await stored()).toBe(1);
    refused();   // inside the window, so it waits
    const real = storage.listCapabilities.bind(storage);
    const spy = vi.spyOn(storage, 'listCapabilities').mockImplementation(async (o) => { await flushAgentRefusals(); return real(o); });
    await removeScout();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    expect(await stored()).toBe(0);
  });

  it('the key it signed in with is gone, and a token of it opens nothing, while the rest is cleared', async () => {
    // A token signed for now, as the key would get it.
    const signedNow = () => agentGone(storage, { sub: SCOUT, owner: 'alice', roles: ['agent'], iatMs: Date.now(), iat: Math.floor(Date.now() / 1000) } as never);
    await new Promise(done => { setTimeout(done, 5); });
    expect(await signedNow()).toBe(false);
    let during: { key?: string; refused: boolean } | undefined;
    const real = storage.listCapabilities.bind(storage);
    const spy = vi.spyOn(storage, 'listCapabilities').mockImplementation(async (o) => {
      during = { key: (await storage.getAgent(SCOUT))?.publicKey, refused: await signedNow() };
      return real(o);
    });
    await removeScout();
    spy.mockRestore();
    expect(during).toEqual({ key: undefined, refused: true });
  });

  it('a new agent of the name, limited right after the record went, keeps its limit', async () => {
    await limit(SCOUT, ['old_tool']);
    const real = storage.deleteAgent.bind(storage);
    const spy = vi.spyOn(storage, 'deleteAgent').mockImplementation(async (gaii) => {
      const out = await real(gaii);
      await agent('scout');
      await limit(SCOUT);
      return out;
    });
    await removeScout();
    spy.mockRestore();
    expect((await listMcpGrants(storage, ALICE)).map(g => g.tools)).toEqual([['list_issues']]);
  });
});

describe('a limit written while its older version is cleaned up', () => {
  /** Runs `write` once, when the clean-up has read the live limits and those in the bin. */
  const afterTheRead = (write: () => Promise<unknown>): void => {
    const real = storage.listDeletedMemory.bind(storage);
    vi.spyOn(storage, 'listDeletedMemory').mockImplementationOnce(async (owner) => {
      const rows = await real(owner);
      await write();
      return rows;
    });
  };

  it.each<[string, () => Promise<number>]>([
    ['of a removed agent', () => removeMcpGrantsOfGrantee(storage, SCOUT)],
    ['another owner wrote for an erased person', () => removeMcpGrantsForAccount(storage, BOB)],
  ])('%s: the new one stays', async (_what, clean) => {
    for (const id of [SCOUT, BOB]) await limit(id, ['old_tool']);
    afterTheRead(async () => { for (const id of [SCOUT, BOB]) await limit(id, ['new_tool']); });
    expect(await clean()).toBe(0);
    expect((await listMcpGrants(storage, ALICE)).map(g => g.tools)).toEqual([['new_tool'], ['new_tool']]);
  });

  it('given again out of the bin: the new one stays', async () => {
    await limit(SCOUT, ['old_tool']);
    const [row] = await storage.listMemory(NS_MCP_GRANT);
    await storage.deleteMemory(NS_MCP_GRANT, row.key);
    afterTheRead(() => limit(SCOUT, ['new_tool']));
    expect(await removeMcpGrantsOfGrantee(storage, SCOUT)).toBe(0);
    expect((await listMcpGrants(storage, ALICE)).map(g => g.tools)).toEqual([['new_tool']]);
  });

  it('kept: with nothing written meanwhile every limit goes, one written many times and one in the bin too', async () => {
    for (const tools of [['a'], ['b'], ['c']]) await limit(SCOUT, tools);
    await limit(`helper#${ALICE}`);
    expect(await removeMcpGrantsOfGrantee(storage, SCOUT)).toBe(1);
    await limit(SCOUT);
    const row = (await storage.listMemory(NS_MCP_GRANT)).find(r => r.key.includes('scout'))!;
    await storage.deleteMemory(NS_MCP_GRANT, row.key);
    expect(await removeMcpGrantsOfGrantee(storage, SCOUT)).toBe(1);
    expect(await limited()).toEqual([`helper#${ALICE}`]);
    expect(await storage.listDeletedMemory(NS_MCP_GRANT)).toEqual([]);
  });
});
