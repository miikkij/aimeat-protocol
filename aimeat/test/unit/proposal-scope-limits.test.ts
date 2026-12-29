/**
 * @file test/unit/proposal-scope-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which permissions a proposed agent can come to hold. The crew runtime that counts a
 *   definition adds only the words every crew agent needs whatever the proposer holds; every other word
 *   it names is a tool's word: within the proposer, and shown before one press approves. The most an
 *   agent may hold on this node (config.maxAgentScopes) limits every proposal, at the proposal, in what
 *   its page shows and in what the approval gives.
 * @usage cd aimeat && pnpm exec vitest run test/unit/proposal-scope-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, L-1).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';

vi.mock('/js/i18n.js', () => ({ t: (k: string) => k, tOr: (_k: string, f: string) => f, getLocale: () => 'en', getLang: () => 'en' }));
const waiting = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock('/js/api.js', () => {
  const get = async () => ({ ok: true, data: { proposals: waiting.rows } });
  return { api: get, apiGet: get, apiPost: get, apiPut: get, apiPatch: get, apiDelete: get };
});

/** The answer of the owner's connected crew runtime, and whether one is connected. */
const crew = vi.hoisted(() => ({ menu: null as unknown }));
vi.mock('../../src/services/crews/ops.js', async (original) => ({
  ...(await original() as object),
  askCrew: async (_c: unknown, _a: unknown, op: string) => ({ ok: true, result: op === 'crew.validate' ? { errors: [] } : crew.menu }),
}));
vi.mock('../../src/services/agent/internal/proposal-def-check.js', async (original) => ({
  ...(await original() as object),
  pickCrewValidator: async () => (crew.menu ? { gaii: 'aaa#alice@aimeat-limits', name: 'aaa' } : undefined),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { approvalPreview, approvalPreviews, listProposals, proposeAgent } from '../../src/services/agent/proposals.js';
import { mergeCounted, type ProposalScopeCheck } from '../../src/services/agent/internal/proposal-scope-check.js';
import { registerAgentProposalRoutes } from '../../src/routes/agents-v2/agent-proposals.js';
import { registerBasicAgentsRoutes } from '../../src/routes/agents-v2/basic-agents.js';
import { BASIC_AGENTS } from '../../src/data/basic-agents.js';
import { nodeContext, provideNodeService } from '../../src/services/node/context.js';

type Any = any;
const NODE = 'aimeat-limits';
const checked: ProposalScopeCheck = { checked: true, by: `aaa#alice@${NODE}`, at: 't', added: [], runtime_added: [], left_out: [] };
const REAL = ['memory:read', 'memory:write', 'ai:use'];
const menu = (required: string[], toolWords: string[] = []) => ({ required_scopes: required, tools: [{ id: 'web', scopes: toolWords }] });
const DEF = { agents: [{ name: 'a', role: 'a', goal: 'g', backstory: 'b', tools: ['web'] }], tasks: [{ id: 't', agent: 'a', description: '{{ctx.prompt}}', expected_output: 'o' }] };

let storage: Storage;
let config: AimeatConfig;
const tunnelBefore = nodeContext().tunnel;
beforeAll(() => {
  provideNodeService('tunnel', {
    isOnline: () => true, isConnected: () => true, closeForGaii: () => undefined, notifyScopesChanged: () => undefined,
    daemonsForOwner: (owner: string) => [{ installId: 'laptop', principals: [`scout#${owner}@${NODE}`], runModes: ['spawn'], name: 'laptop', features: [] }],
    // The connector takes each offered agent on, which the node reads from the agent's own record.
    invokeOnPrincipal: async (_t: string, call: Any) => {
      const names = (call.input?.agents ?? []).map((a: Any) => a.name);
      for (const n of names) await storage.updateAgent(`${n}#alice@${NODE}`, { publicKey: 'pinned', enrolledAt: new Date().toISOString() });
      return { ok: true, result: { enrolled: names } };
    },
  } as never);
});
afterAll(() => { provideNodeService('tunnel', tunnelBefore); });
const narrow = { sub: `helper#alice@${NODE}`, owner: 'alice', roles: ['agent'], scopes: ['memory:write'] };
const person = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] as string[] };
const ask = (extra: Any = {}) => ({ name: 'sales-summary', purpose: 'Reads the weekly sales and writes a short summary.', scopes: [] as string[], ...extra });
const codes = (p: Any) => (p.warnings ?? []).map((w: Any) => w.code);

beforeEach(async () => {
  setThisNodeId(NODE);
  crew.menu = null;
  waiting.rows = [];
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', maxAgentScopes: ['*'] };
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
});

async function propose(principal: Any, extra: Any = {}): Promise<Any> {
  const out = await proposeAgent({ config, storage }, principal, ask(extra));
  if (!out.ok) throw new Error(`${out.status} ${out.code} ${out.message}`);
  return out.proposal;
}

/** A call to the agent routes, as the person signed in. */
async function press(path: string, body: Any = {}): Promise<{ status: number; body: Any }> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as Any).auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [], nodeId: NODE }; next(); });
  registerAgentProposalRoutes(app as never, config, storage);
  registerBasicAgentsRoutes(app as never, config, storage);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/agents/v2/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  } finally { server.close(); }
}
const approve = (id: string, body: Any = {}) => press(`agent-proposals/${id}/approve`, { first_run: false, ...body });
const heldBy = async (name: string) => (await storage.getAgent(`${name}#alice@${NODE}`))?.defaultScopes?.slice().sort();

describe('the words a crew runtime says it needs itself', () => {
  it('gives an agent proposer only the words every crew agent needs, and names the others', () => {
    const r = mergeCounted([], { check: checked, runtime: ['memory:read', '*', 'memory:read-as-owner'], job: [] }, { scopes: ['memory:write'] });
    expect(r.scopes).toEqual(['memory:read']);
    expect(r.check).toMatchObject({ runtime_added: ['memory:read'], added: [], left_out: ['*', 'memory:read-as-owner'] });
  });

  it('puts an unusual word in `added` for a person, not in the runtime\'s own', () => {
    const r = mergeCounted([], { check: checked, runtime: ['memory:read', 'exchange:write'], job: [] }, null);
    expect(r.check).toMatchObject({ runtime_added: ['memory:read'], added: ['exchange:write'], left_out: [] });
  });

  it('a proposal by an agent does not carry what a connected runtime names beyond the proposer', async () => {
    crew.menu = menu([...REAL, '*', 'memory:read-as-owner']);
    const p = await propose(narrow, { crew_def: DEF });
    expect(p.scopes.slice().sort()).toEqual([...REAL].sort());
    expect(codes(p)).toContain('SCOPES_LEFT_OUT');
  });

  it('kept: the words of a real crewaimeat still reach an agent proposed without them', async () => {
    crew.menu = menu(REAL);
    const p = await propose(narrow, { crew_def: DEF });
    expect(p.scopes.slice().sort()).toEqual([...REAL].sort());
    expect(p.scope_check).toMatchObject({ checked: true, left_out: [] });
    expect(codes(p)).not.toContain('SCOPES_LEFT_OUT');
    expect((await approve(p.id)).status).toBe(200);
    expect(await heldBy('sales-summary')).toEqual([...REAL].sort());
  });

  it('kept: a person\'s own proposal gets every counted tool word', async () => {
    crew.menu = menu(REAL, ['messages:read', 'messages:send']);
    expect((await propose(person, { crew_def: DEF })).scopes).toEqual(expect.arrayContaining([...REAL, 'messages:read', 'messages:send']));
  });
});

describe('one press that proposes and approves', () => {
  const stop = async (proposal: Any, shown: string[]) =>
    (await import('../../public/js/services/agent-proposal.js' as string)).approvalStop({ proposal: { id: 'p1', proposed_by: 'alice', ...proposal } }, shown, 'News');

  it.each(['*', 'exchange:write'])('stops for %s, which the page did not show, also when it is recorded as the runtime\'s', async (word) => {
    const got = await stop({ scopes: ['memory:read', word], scope_check: { checked: true, added: [], runtime_added: [word] } }, ['memory:read']);
    expect(got).toMatchObject({ reason: 'permissions' });
  });

  it('kept: does not stop for the words every agent gets', async () => {
    expect(await stop({ scopes: ['storage:read', ...REAL], scope_check: { checked: true, added: [], runtime_added: REAL } }, ['storage:read'])).toBeNull();
  });
});

describe('the most an agent may hold on this node', () => {
  const LIMIT = ['memory:read', 'memory:write', 'ai:use', 'storage:read'];

  it('leaves a word out of a person\'s proposal, says so, and shows and gives the same list', async () => {
    config.maxAgentScopes = LIMIT;
    const p = await propose(person, { scopes: ['storage:read', 'exchange:write'] });
    expect(p.scopes.slice().sort()).toEqual(['memory:read', 'memory:write', 'storage:read']);
    const warning = p.warnings.find((w: Any) => w.code === 'SCOPES_ABOVE_SERVER_LIMIT');
    expect(warning?.message).toContain('exchange:write');
    expect((await approvalPreview({ config, storage }, 'alice', p.scopes)).holds).toEqual(p.scopes);
    expect((await approve(p.id)).status).toBe(200);
    expect(await heldBy('sales-summary')).toEqual(['memory:read', 'memory:write', 'storage:read']);
  });

  it('holds at the approval of a proposal stored before the operator set it', async () => {
    const p = await propose(person, { scopes: ['storage:read', 'exchange:write'] });
    expect(p.scopes).toContain('exchange:write');
    config.maxAgentScopes = LIMIT;
    const [shown] = await approvalPreviews({ config, storage }, 'alice', [p.scopes]);
    expect(shown.holds).not.toContain('exchange:write');
    expect((await approve(p.id, { seen_scopes: shown.holds })).status).toBe(200);
    expect(await heldBy('sales-summary')).toEqual(['memory:read', 'memory:write', 'storage:read']);
  });

  it('holds for the basic agents, which keep their whole list without a limit', async () => {
    const concierge = BASIC_AGENTS.find((a) => a.name === 'concierge')!;
    const outside = concierge.scopes.find((w) => !LIMIT.includes(w))!;
    expect(outside).toBeTruthy();
    config.maxAgentScopes = LIMIT;
    expect((await press('basic-agents')).status).toBeLessThan(300);
    expect(await heldBy('concierge')).toEqual(concierge.scopes.filter((w) => LIMIT.includes(w)).sort());
    await storage.deleteAgent(`concierge#alice@${NODE}`);
    config.maxAgentScopes = ['*'];
    expect((await press('basic-agents')).status).toBeLessThan(300);
    expect(await heldBy('concierge')).toEqual([...concierge.scopes].sort());
  });

  it('holds for a tool word the crew runtime counted', async () => {
    config.maxAgentScopes = LIMIT;
    crew.menu = menu(REAL, ['messages:send']);
    const p = await propose(person, { crew_def: DEF });
    expect(p.scopes).not.toContain('messages:send');
    expect(p.scope_check.left_out).toEqual(['messages:send']);
    const warning = p.warnings.find((w: Any) => w.code === 'SCOPES_ABOVE_SERVER_LIMIT');
    expect(warning?.message).toContain('messages:send');
    expect(codes(p)).not.toContain('SCOPES_LEFT_OUT');
  });

  it('kept: "everything" is everything this node lets an agent hold, without the words no wildcard has', async () => {
    config.maxAgentScopes = [...LIMIT, 'secrets:manage'];
    expect((await propose(person, { scopes: ['*'] })).scopes.slice().sort()).toEqual([...LIMIT].sort());
  });

  it('kept: with no limit set, a proposal asks for what it asks', async () => {
    const p = await propose(person, { scopes: ['*', 'exchange:write'] });
    expect(p.scopes).toEqual(expect.arrayContaining(['*', 'exchange:write']));
    expect(codes(p)).not.toContain('SCOPES_ABOVE_SERVER_LIMIT');
    expect(await listProposals({ config, storage }, 'alice')).toHaveLength(1);
  });
});
