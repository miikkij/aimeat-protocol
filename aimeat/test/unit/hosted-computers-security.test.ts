/**
 * @file test/unit/hosted-computers-security.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a copied key, a second process, an account's own record and a move of the account can do to a
 *   computer the operator runs for the account (services/operator/hosted-computers.ts, connector/registry.ts), and
 *   beside each the designed use that still works. The live connections are a stub: `live` holds them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hosted-computers-security.test.ts
 * @version-history
 *   2026-12-30 — The same key on two of the person's own computers ends with either one's removal (it asserted the opposite).
 *   2026-12-30 — An anchor widened earlier is narrowed at the next start; the survey of a shared place leaves it out.
 *   2026-12-29 — The operator's record of the agents on a computer; the lists and defaults that leave its anchor out.
 *   v1.0.0 — 2026-12-29 — Initial (security reading of consumer accounts phase 9).
 */
import { randomBytes } from 'node:crypto';
import { describe, it, expect, beforeEach, vi } from 'vitest';

const live = vi.hoisted(() => ({ now: [] as Array<{ installId: string; principals: string[]; name: string | null; runModes: null; features: null }> }));
vi.mock('../../src/services/node/connected-daemons.js', async (orig) => ({
  ...await orig<typeof import('../../src/services/node/connected-daemons.js')>(),
  connectedDaemons: (owner: string) => live.now.filter(d => d.principals.some(p => p.includes(`#${owner}@`))),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentRecord, GHIIRecord, OrganismRecord, OwnerRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import {
  CONNECTORS_KEY, connectorListAnswer, listConnectors, onHostedComputers, recordPlacement, renameConnector, startConnectorRegistry, syncConnectors,
} from '../../src/services/connector/registry.js';
import { reportAgentPrograms } from '../../src/services/connector-programs/programs.js';
import { addHostedComputer, endHostedComputer, hostedComputerView, replaceHostedKey, type HostedAnswer } from '../../src/services/operator/hosted-computers.js';
import { hostedComputerRecords, type HostedComputer } from '../../src/services/computer-record/hosted.js';
import { endComputer, removeComputer } from '../../src/services/agents/remove-computer.js';
import { surveyPlace } from '../../src/services/agent/internal/stop-survey.js';
import { rosterAgentsFor } from '../../src/services/organism/operations/privacy.js';
import { ownerExportSections } from '../../src/services/owner-export/account-sections.js';
import { sectionsAsJsonObject } from '../../src/services/owner-export/json-stream.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { SecurityTabService } from '../../src/services/db/security-tab-db-service.js';
import { givePlaceDefaultToEveryAgent } from '../../src/services/agent/place-agent-scopes.js';
import { setStandingWords } from '../../src/services/ai-standing/settings.js';
import { ANCHOR_SCOPES } from '../../src/services/agent-record/anchor.js';
import { standingAgents } from '../../src/storage/withheld.js';
import { operatorActor } from '../../src/services/operator-record/access-audit.js';
import { agentSessionCaller, type CallerContext } from '../../src/services/caller-context.js';

const NODE = 'node-hosted-sec';
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', agentOperatorAnchors: true, connectTunnelEnabled: true } as AimeatConfig;
const actor = operatorActor(`shop#keeper@${NODE}`);
const ghii = `alice@${NODE}`;
const key = () => randomBytes(32).toString('base64url');
const gaiiOf = (name: string, owner = 'alice') => `${name}#${owner}@${NODE}`;
const alice = { principal: ghii, owner: 'alice', ownerGhii: ghii, inPerson: true, kind: 'owner' } as unknown as CallerContext;

let storage: Storage;
let deps: { config: AimeatConfig; storage: Storage };

async function addAgent(name: string, on: string, more: Record<string, unknown> = {}): Promise<void> {
  const now = new Date().toISOString();
  await storage.createAgent({
    name, gaii: gaiiOf(name), owner: 'alice', publicKey: `key-${name}`, status: 'active', defaultScopes: ['memory:read'],
    identityVersion: 2, enrolledAt: now, createdAt: now, updatedAt: now, lastSeen: now, morselBalance: 0, trustScore: 0, capabilities: [], ...more,
  } as unknown as AgentRecord);
  await recordPlacement(deps, 'alice', [name], on);
}
const ok = (out: HostedAnswer) => { if (!out.ok) throw new Error(`${out.status} ${out.code}: ${out.message}`); return out.view; };
const refusal = (out: HostedAnswer) => (out.ok ? `accepted ${out.status}` : `${out.status} ${out.code}`);
const add = (ref: string, publicKey = key(), owner = 'alice', on = deps) => addHostedComputer(on, actor, owner, ref, { public_key: publicKey, name: 'My agents' });
const anchors = async () => (await storage.getAgentsByOwner('alice')).filter(a => a.name.startsWith('agent-computer-')).map(a => a.name);
const keyOf = async (name: string) => (await storage.getAgent(gaiiOf(name)))?.publicKey;
const rowOf = async (id: string) => (await listConnectors(deps, 'alice')).find(r => r.id === id);
/** What is connected right now, and what the connector list makes of it. */
async function connected(...rows: Array<[string, string[]]>): Promise<void> {
  live.now = rows.map(([installId, names]) => ({ installId, principals: names.map(n => gaiiOf(n)), name: installId, runModes: null, features: null }));
  await syncConnectors(deps, 'alice');
}
/** The storage, with `change` made by another process right before the first call of `method`. */
function before(method: string, change: () => Promise<unknown>): Storage {
  let done = false;
  return new Proxy(storage, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv) as unknown;
      if (typeof v !== 'function') return v;
      return async (...a: unknown[]) => {
        if (prop === method && !done) { done = true; await change(); }
        return (v as (...x: unknown[]) => unknown).apply(target, a);
      };
    },
  });
}
const rewrite = (change: (c: HostedComputer) => Partial<HostedComputer>) =>
  hostedComputerRecords(storage).update(ghii, 'order-1', c => ({ ...c!, ...change(c!) }), { existingOnly: true });

beforeEach(async () => {
  live.now = [];
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { config, storage };
  const now = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: now, updatedAt: now, totpEnabled: false } as GHIIRecord);
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  }
});

describe('a key', () => {
  it('that ended is never taken again, on any order of any account', async () => {
    const [first, second] = [key(), key()];
    ok(await add('order-1', first));
    ok(await replaceHostedKey(deps, actor, 'alice', 'order-1', second));
    expect(refusal(await replaceHostedKey(deps, actor, 'alice', 'order-1', first))).toBe('409 KEY_ENDED');
    expect(refusal(await add('order-2', first))).toBe('409 KEY_ENDED');
    ok(await endHostedComputer(deps, actor, 'alice', 'order-1'));
    expect(refusal(await add('order-9', second, 'bob'))).toBe('409 KEY_ENDED');
    expect(await anchors()).toEqual([]);
    expect(ok(await add('order-9', key(), 'bob')).state).toBe('waiting');
  });

  it('of one computer is refused for another, for a new order and for a replacement', async () => {
    const taken = key();
    ok(await add('order-1', taken));
    ok(await add('order-9', key(), 'bob'));
    expect(refusal(await add('order-8', taken, 'bob'))).toBe('409 KEY_IN_USE');
    expect(refusal(await replaceHostedKey(deps, actor, 'bob', 'order-9', taken))).toBe('409 KEY_IN_USE');
    expect(refusal(await add('order-1', taken))).toBe('accepted 200');
  });

  it('that was copied to another computer ends with the computer it came from', async () => {
    const { connector_id: id } = ok(await add('order-1'));
    const [anchor] = await anchors();
    await addAgent('worker', id);
    await connected([id, [anchor!, 'worker']]);
    await connected([id, [anchor!]], ['stranger-pc', ['worker']]);
    expect((await rowOf(id))?.signed_in_before).toEqual(['worker']);
    ok(await endHostedComputer(deps, actor, 'alice', 'order-1'));
    expect(await keyOf('worker')).not.toBe('key-worker');
  });

  it('that the person gave the agent on their own computer stays when the hosted one ends', async () => {
    const { connector_id: id } = ok(await add('order-1'));
    const [anchor] = await anchors();
    await addAgent('worker', id);
    await connected([id, [anchor!, 'worker']]);
    await connected([id, [anchor!]], ['stranger-pc', ['worker']]);
    // An enrolment on the person's own computer gives a new key, so the copy is dead.
    await storage.updateAgent(gaiiOf('worker'), { publicKey: 'key-new' } as never);
    await recordPlacement(deps, 'alice', ['worker'], 'home-pc');
    await connected([id, [anchor!]], ['home-pc', ['worker']]);
    expect((await rowOf(id))?.signed_in_before).toEqual([]);
    ok(await endHostedComputer(deps, actor, 'alice', 'order-1'));
    expect(await keyOf('worker')).toBe('key-new');
  });

  // Until 2026-12-30 this asserted that the key stayed: the removal of a lost computer then left a working key on it.
  it('on the person\'s own computer ends with it too when the other one connected with the same key, and the agent waits for a new one', async () => {
    await addAgent('worker', 'home-pc');
    await connected(['laptop', ['worker']]);
    await connected();
    expect((await rowOf('home-pc'))?.signed_in_before).toEqual(['worker']);
    expect(await removeComputer(deps, alice, 'home-pc', { inPerson: true })).toMatchObject({ ok: true, data: { waiting_for_computer: ['worker'] } });
    expect(await keyOf('worker')).toBe('');
  });
});

describe('the account\'s own connector list, emptied', () => {
  const emptied = async () => {
    const { connector_id: id } = ok(await add('order-1'));
    await addAgent('worker', id);
    await storage.deleteMemory(ghii, CONNECTORS_KEY);
    return id;
  };

  it('hides neither the operator\'s computer nor the agents on it, and the person can name and remove it', async () => {
    const id = await emptied();
    expect(await rowOf(id)).toMatchObject({ name: 'My agents', agents: ['worker'], hosted: { connected_before: true, key_used: true } });
    expect(await renameConnector(deps, 'alice', id, 'Keittiö')).toMatchObject({ ok: true, connector: { name: 'Keittiö', agents: ['worker'] } });
    expect((await removeComputer(deps, alice, id, { inPerson: true })).ok).toBe(true);
    expect(await keyOf('worker')).not.toBe('key-worker');
    expect(await listConnectors(deps, 'alice')).toEqual([]);
  });

  it('does not keep an old key alive when the operator gives the computer a new one', async () => {
    const id = await emptied();
    const out = await replaceHostedKey(deps, actor, 'alice', 'order-1', key());
    expect(out).toMatchObject({ ok: true, ended: { waiting: 1 } });
    expect(await keyOf('worker')).toBe('');
    expect((await rowOf(id))?.waiting).toEqual(['worker']);
  });

  it('hides no agent whose new key was seen connected from the computer only', async () => {
    const id = await emptied();
    const [anchor] = await anchors();
    await storage.updateAgent(gaiiOf('worker'), { publicKey: 'key-renewed' } as never);
    await connected([id, [anchor!, 'worker']]);
    live.now = [];
    await storage.deleteMemory(ghii, CONNECTORS_KEY);
    ok(await endHostedComputer(deps, actor, 'alice', 'order-1'));
    expect(await keyOf('worker')).toBe('');
  });

  it('gives the computer no agent that has moved to the person\'s own computer', async () => {
    const id = await emptied();
    await storage.updateAgent(gaiiOf('worker'), { publicKey: 'key-new' } as never);
    await recordPlacement(deps, 'alice', ['worker'], 'home-pc');
    expect((await rowOf(id))?.agents).toEqual([]);
    ok(await endHostedComputer(deps, actor, 'alice', 'order-1'));
    expect(await keyOf('worker')).toBe('key-new');
    expect((await hostedComputerRecords(storage).get(ghii, 'order-1'))?.held).toEqual([{ name: 'worker', key: 'key-worker' }]);
  });
});

it('the holder of the connection is in no answer about the person\'s agents, and no setting widens it', async () => {
  const { connector_id: id } = ok(await add('order-1'));
  await addAgent('worker', id);
  const [anchor] = await anchors();
  expect((await new SecurityTabService(storage, config).overview('alice', undefined)).agents.map(a => a.gaii)).toEqual([gaiiOf('worker')]);
  expect(standingAgents(await storage.listAgents()).map(a => a.name)).toEqual(['worker']);
  const scopes = async (name: string) => (await storage.getAgent(gaiiOf(name)))?.defaultScopes ?? [];
  await givePlaceDefaultToEveryAgent(storage, { ...config, siteLinks: { purchasePlan: 'Solo' }, maxAgentScopes: ['*'] } as unknown as AimeatConfig);
  await setStandingWords({ storage, config: { ...config, standingEnabled: true, standingMoney: true, maxAgentScopes: ['*'] } as AimeatConfig }, ghii, ['commerce:psp'], ghii);
  expect((await scopes('worker')).length).toBeGreaterThan(20);
  expect(await scopes('worker')).toContain('commerce:psp');
  expect(await scopes(anchor!)).toEqual([...ANCHOR_SCOPES]);
});

it('a holder that an earlier version widened has its two permissions again after a start, and the agents keep theirs', async () => {
  ok(await add('order-1'));
  await addAgent('worker', 'home-pc');
  const [anchor] = await anchors();
  const place = { ...config, siteLinks: { purchasePlan: 'Solo' }, maxAgentScopes: ['*'] } as unknown as AimeatConfig;
  await givePlaceDefaultToEveryAgent(storage, place);
  const worker = (await storage.getAgent(gaiiOf('worker')))!.defaultScopes;
  await storage.updateAgent(gaiiOf(anchor!), { defaultScopes: [...worker!] });
  const { agents } = await givePlaceDefaultToEveryAgent(storage, place);
  expect((await storage.getAgent(gaiiOf(anchor!)))?.defaultScopes).toEqual([...ANCHOR_SCOPES]);
  expect((await storage.getAgent(gaiiOf('worker')))?.defaultScopes).toEqual(worker);
  expect(agents).toEqual([]);
});

describe('a second process', () => {
  it('that ends the order while its key is made: the key is taken back, and the end is finished by the same call', async () => {
    const out = await add('order-1', key(), 'alice', { config, storage: before('createAgent', () => rewrite(c => ({ removed_at: new Date().toISOString(), replaced: [c.anchor] }))) });
    expect(refusal(out)).toBe('409 COMPUTER_REMOVED');
    expect(await anchors()).toEqual([]);
    expect(await listConnectors(deps, 'alice')).toEqual([]);
    expect(ok(await endHostedComputer(deps, actor, 'alice', 'order-1')).state).toBe('removed');
  });

  it('that replaces the key while the first is made: the first is taken back, and the order stays', async () => {
    const next = key();
    const out = await add('order-1', key(), 'alice', { config, storage: before('createAgent', () => rewrite(c => ({ anchor: 'agent-computer-0000beef', public_key: next, replaced: [c.anchor] }))) });
    expect(refusal(out)).toBe('503 RETRY');
    expect(await anchors()).toEqual([]);
    expect((await hostedComputerRecords(storage).get(ghii, 'order-1'))?.public_key).toBe(next);
    expect(ok(await replaceHostedKey(deps, actor, 'alice', 'order-1', next)).state).toBe('waiting');
    expect(await anchors()).toEqual(['agent-computer-0000beef']);
  });

  it('that gave the computer its new key while the agents were read: no agent is cut off, and the row stays', async () => {
    const { connector_id: id } = ok(await add('order-1'));
    await addAgent('worker', id);
    const row = { ...(await rowOf(id))!, anchors: [] };
    const out = await endComputer(deps, { owner: 'alice', principal: actor.actorGaii }, row, { inPerson: true, keepConnector: true, still: async () => false });
    expect(out).toMatchObject({ ok: false, status: 503, code: 'RETRY' });
    expect(await keyOf('worker')).toBe('key-worker');
    expect((await rowOf(id))?.agents).toEqual(['worker']);
  });

  it('a new order that the node refuses leaves its reference free', async () => {
    const full = { ...config, maxAgentsPerOwner: 0 } as AimeatConfig;
    const refusing = before('createAgent', async () => { throw Object.assign(new Error('the store is full')); });
    await expect(add('order-1', key(), 'alice', { config: full, storage: refusing })).rejects.toThrow('the store is full');
    expect(ok(await hostedComputerView(deps, 'alice', 'order-1')).state).toBe('unfinished');
    expect(refusal(await endHostedComputer(deps, actor, 'alice', 'order-1'))).toBe('accepted 200');
  });
});

it('an agent keeps the access token its approval stands on, so revoking that token still ends it', async () => {
  const now = new Date().toISOString();
  for (const id of ['pat-1', 'pat-2', 'pat-3']) {
    await storage.createPat({
      id, tokenHash: `hash-${id}`, label: id, owner: 'alice', scopes: [], grantOwner: true, grantOperator: false, readOwnerData: false,
      gaii: ghii, createdAt: now, expiresAt: null, lastUsedAt: null, revoked: false,
    } as never);
  }
  const { connector_id: id } = ok(await add('order-1'));
  await addAgent('worker', id, { approvedByPat: 'pat-1' });
  ok(await replaceHostedKey(deps, actor, 'alice', 'order-1', key()));
  expect((await storage.getAgent(gaiiOf('worker')))?.approvedByPat).toBe('pat-1');
  expect((await rowOf(id))?.waiting).toEqual(['worker']);
  await addAgent('helper', id, { approvedByPat: 'pat-2' });
  ok(await endHostedComputer(deps, actor, 'alice', 'order-1'));
  expect((await storage.getAgent(gaiiOf('helper')))?.approvedByPat).toBe('pat-2');
  // A removal in the person's own name is their new approval.
  await addAgent('mine', 'home-pc', { approvedByPat: 'pat-3' });
  expect((await removeComputer(deps, alice, 'home-pc', { inPerson: true, approvedByPat: null })).ok).toBe(true);
  expect((await storage.getAgent(gaiiOf('mine')))?.approvedByPat ?? null).toBeNull();
});

it('only the computer\'s own key makes it ready: an agent that presents its install id does not', async () => {
  const told: string[] = [];
  const stop = startConnectorRegistry(deps, { onFirstConnect: async (owner, name) => { told.push(`${owner}: ${name}`); } });
  try {
    const { connector_id: id } = ok(await add('order-1'));
    const [anchor] = await anchors();
    await addAgent('worker', 'home-pc');
    await connected([id, ['worker']]);
    expect([told, ok(await hostedComputerView(deps, 'alice', 'order-1')).state]).toEqual([[], 'waiting']);
    expect((await rowOf(id))?.hosted).toMatchObject({ connected_before: false, key_used: false });
    await connected([id, [anchor!]]);
    expect([told, ok(await hostedComputerView(deps, 'alice', 'order-1')).state]).toEqual([['alice: My agents'], 'online']);
    await connected([id, [anchor!]]);
    expect(told).toHaveLength(1);
  } finally { stop(); }
});

it('a program the account\'s own record calls allowed is declined on the hosted computer, and runs on the person\'s own', async () => {
  const { connector_id: id } = ok(await add('order-1'));
  const [anchor] = await anchors();
  const hash = 'b'.repeat(64);
  const answerOn = async (install: string, names: string[]) => {
    await connected([install, names]);
    const rec = (await storage.getMemory(ghii, CONNECTORS_KEY))!;
    const value = rec.value as { connectors: Array<Record<string, unknown>> };
    value.connectors.find(c => c.id === install)!.program_asks = { [hash]: { decision: 'allowed', decided_at: new Date().toISOString(), request_id: null, agent: 'worker' } };
    await storage.setMemory({ ...rec, value, version: rec.version + 1 });
    const caller = agentSessionCaller(gaiiOf('worker'), 'alice', ['agent:write'], NODE, storage);
    const out = await reportAgentPrograms(deps, caller, { hash, status: 'waiting', runner: 'run.cmd' });
    return out.ok ? (out.answer as { decision: string }).decision : out.code;
  };
  await addAgent('worker', id);
  expect(await answerOn(id, [anchor!, 'worker'])).toBe('declined');
  expect(await answerOn('home-pc', ['worker'])).toBe('allowed');
});

it('the operator reads the name they gave, and the person the one they chose', async () => {
  const { connector_id: id } = ok(await add('order-1'));
  await renameConnector(deps, 'alice', id, 'A private name');
  expect(JSON.stringify(ok(await hostedComputerView(deps, 'alice', 'order-1')))).not.toContain('A private name');
  expect((await rowOf(id))?.name).toBe('A private name');
  expect((await connectorListAnswer(deps, 'alice')).connectors[0]?.name).toBe('A private name');
});

it('a member list names the person\'s agents and not the holder of their computer\'s connection', async () => {
  ok(await add('order-1'));
  await addAgent('worker', 'home-pc');
  const rows = await rosterAgentsFor(storage, { id: 'org-1' } as unknown as OrganismRecord, { isOperator: true }, true, ['alice']);
  expect(rows?.get('alice')?.map(a => a.name)).toEqual(['worker']);
});

it('the survey of a shared place counts a member\'s agents and not the holder of their computer\'s connection', async () => {
  ok(await add('order-1'));
  await addAgent('worker', 'home-pc');
  const place = { id: 'org-1', agentGaiis: [] } as unknown as OrganismRecord;
  const withMember = new Proxy(storage, { get: (t, p, r) => (p === 'listMembers' ? async () => [{ ghii }] : Reflect.get(t, p, r) as unknown) });
  expect((await surveyPlace({ storage: withMember, config } as never, place)).agents.map(a => a.name)).toEqual(['worker']);
});

describe('what leaves the node', () => {
  it('has no key that is on the operator\'s disk, and the keys of the person\'s own computers', async () => {
    const { connector_id: id } = ok(await add('order-1'));
    const [anchor] = await anchors();
    await addAgent('worker', id);
    await addAgent('mine', 'home-pc');
    expect(await onHostedComputers(deps, 'alice')).toEqual({ anchors: new Set([anchor]), agents: new Set(['worker']) });
    const reader = readerFor({ storage, config }, { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] });
    let text = '';
    for await (const piece of sectionsAsJsonObject(ownerExportSections({ storage, config }, { name: 'alice', owner: (await storage.getOwner('alice')) as OwnerRecord, reader, memories: false, provenance: false }))) text += piece;
    const { agents } = JSON.parse(text) as { agents: Array<{ gaii: string; public_key: string; on_hosted_computer?: boolean }> };
    expect(agents.map(a => [a.gaii, a.public_key, a.on_hosted_computer]).sort()).toEqual([[gaiiOf('mine'), 'key-mine', undefined], [gaiiOf('worker'), '', true]]);
  });
});
