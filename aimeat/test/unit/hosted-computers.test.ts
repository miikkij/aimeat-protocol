/**
 * @file test/unit/hosted-computers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A computer the operator runs for an account (services/operator/hosted-computers.ts) when a call is
 *   sent twice, stops in the middle, races another one, or names an order, a key or an account it must not
 *   change. The path with real connector sockets is test/e2e-hosted-computers.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hosted-computers.test.ts
 * @version-history
 *   2026-12-30 — A new order while the connector tunnel is off.
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 9).
 */
import { randomBytes } from 'node:crypto';
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentRecord, GHIIRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { connectorListAnswer, listConnectors, recordPlacement } from '../../src/services/connector/registry.js';
import {
  addHostedComputer, endHostedComputer, hostedComputersPage, hostedComputerView, replaceHostedKey, type HostedAnswer, type HostedView,
} from '../../src/services/operator/hosted-computers.js';
import { hostedComputerRecords } from '../../src/services/computer-record/hosted.js';
import { recordProgramDecision } from '../../src/services/connector/program-decision.js';
import { setProgramDecision } from '../../src/services/connector-programs/programs.js';
import { removeComputer } from '../../src/services/agents/remove-computer.js';
import { mainAiOf } from '../../src/services/ai/internal/ai-status.js';
import { ownerAgents } from '../../src/services/goals/internal/goals-agents.js';
import { ownStopPicture } from '../../src/services/agent/stop-picture.js';
import { readHomeAgents } from '../../src/services/home/agents.js';
import { readHomeState } from '../../src/services/home/state.js';
import { overviewCallerOf, readOverview } from '../../src/services/overview/overview-read.js';
import { PORTFOLIO_HTML_KEY, portfolioReadGaiis, portfolioWriteGaii } from '../../src/services/portfolio-record/config.js';
import { resolvePublishedPortfolio } from '../../src/services/portfolio-record/published.js';
import { operatorActor } from '../../src/services/operator-record/access-audit.js';
import type { CallerContext } from '../../src/services/caller-context.js';

const NODE = 'node-hosted';
const config = { ...loadConfig().config, nodeId: NODE, agentOperatorAnchors: true, connectTunnelEnabled: true } as AimeatConfig;
const actor = operatorActor(`shop#keeper@${NODE}`);
const key = () => randomBytes(32).toString('base64url');
const gaiiOf = (name: string, owner = 'alice') => `${name}#${owner}@${NODE}`;
const inPerson = (owner: string) => ({ principal: `${owner}@${NODE}`, owner, ownerGhii: `${owner}@${NODE}`, inPerson: true, kind: 'owner' }) as unknown as CallerContext;

let storage: Storage;
let deps: { config: AimeatConfig; storage: Storage };

async function addOwner(name: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: now, updatedAt: now, totpEnabled: false } as GHIIRecord);
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
}
async function addAgent(name: string, on: string, owner = 'alice'): Promise<void> {
  const now = new Date().toISOString();
  await storage.createAgent({
    name, gaii: gaiiOf(name, owner), owner, publicKey: `key-${name}`, status: 'active', defaultScopes: ['memory:read'],
    identityVersion: 2, enrolledAt: now, createdAt: now, updatedAt: now, lastSeen: now, morselBalance: 0, trustScore: 0, capabilities: [],
  } as unknown as AgentRecord);
  await recordPlacement(deps, owner, [name], on);
}
const ok = (out: HostedAnswer): Extract<HostedAnswer, { ok: true }> => { if (!out.ok) throw new Error(`${out.status} ${out.code}: ${out.message}`); return out; };
const add = async (ref: string, publicKey: string, more: { name?: string | null; notice?: string | null } = {}, owner = 'alice') => addHostedComputer(deps, actor, owner, ref, { public_key: publicKey, ...more });
const refusal = (out: HostedAnswer) => (out.ok ? `accepted ${out.status}` : `${out.status} ${out.code}`);
const anchorsOf = async (owner = 'alice') => (await storage.getAgentsByOwner(owner)).filter(a => a.name.startsWith('agent-computer-')).map(a => a.name).sort();
const acts = async (action: string, owner = 'alice') => (await storage.listAccountEvents({ ownerGhii: `${owner}@${NODE}`, limit: 100 })).filter(e => e.kind === 'operator_acted' && (e.data as any)?.action === action);

/** The storage, with one call of \`method\` failing: what the call before it wrote stays, as when the process ends there. */
function stopsAt(method: string): Storage {
  let done = false;
  return new Proxy(storage, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv) as unknown;
      if (typeof v !== 'function') return v;
      return prop !== method ? (v as (...a: unknown[]) => unknown).bind(target) : async (...a: unknown[]) => {
        if (!done) { done = true; throw new Error('the process ended here'); }
        return (v as (...x: unknown[]) => unknown).apply(target, a);
      };
    },
  });
}

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { config, storage };
  await addOwner('alice');
  await addOwner('bob');
});

describe('an order', () => {
  it('makes one computer that the person sees before it connects, and the same call again changes nothing', async () => {
    const k = key();
    const first = ok(await add('order-1', k, { name: 'My agents', notice: 'Paid until the last of the month.' }));
    expect([first.status, first.changed, first.view.state]).toEqual([201, true, 'waiting']);
    const again = ok(await add('order-1', k, { name: 'My agents' }));
    expect([again.status, again.changed, again.view.connector_id]).toEqual([200, false, first.view.connector_id]);
    expect(await anchorsOf()).toHaveLength(1);
    expect(await acts('add')).toHaveLength(1);
    const rows = await listConnectors(deps, 'alice');
    expect(rows.map(r => [r.id, r.name, r.online, r.runs_crews, r.hosted])).toEqual([
      [first.view.connector_id, 'My agents', false, true, { notice: 'Paid until the last of the month.', connected_before: false, key_used: false }],
    ]);
    expect(await listConnectors(deps, 'bob')).toEqual([]);
  });

  it('sent twice at the same moment makes one computer', async () => {
    const k = key();
    const [a, b] = await Promise.all([add('order-1', k), add('order-1', k)]);
    expect(ok(a).view.connector_id).toBe(ok(b).view.connector_id);
    expect(await anchorsOf()).toHaveLength(1);
    expect(await acts('add')).toHaveLength(1);
  });

  it('that stopped before its key was made says so, and the same call finishes it', async () => {
    const k = key();
    await expect(addHostedComputer({ config, storage: stopsAt('createAgent') }, actor, 'alice', 'order-1', { public_key: k })).rejects.toThrow('the process ended here');
    expect(ok(await hostedComputerView(deps, 'alice', 'order-1')).view.state).toBe('unfinished');
    expect(ok(await add('order-1', k)).view.state).toBe('waiting');
    expect(await anchorsOf()).toHaveLength(1);
  });

  it('changes the text for the person, and null takes it away', async () => {
    const k = key();
    ok(await add('order-1', k, { notice: 'The last bill is open.' }));
    expect(ok(await add('order-1', k, { notice: 'Paid.\nThank you.' })).view.notice).toBe('Paid. Thank you.');
    expect(ok(await add('order-1', k)).view.notice).toBe('Paid. Thank you.');
    expect(ok(await add('order-1', k, { notice: null })).view.notice).toBeNull();
    expect(await acts('add')).toHaveLength(1);
  });

  it('is refused for another key, a bad key, a bad reference, an unknown, closed or read-only account, and with the switch off', async () => {
    const k = key();
    ok(await add('order-1', k));
    expect(refusal(await add('order-1', key()))).toBe('409 KEY_DIFFERS');
    expect(refusal(await add('order-2', 'not a key'))).toBe('400 INVALID_INPUT');
    expect(refusal(await add('../order', k))).toBe('400 INVALID_INPUT');
    expect(refusal(await add('order-2', k, {}, 'nobody'))).toBe('404 NOT_FOUND');
    await storage.updateOwner('bob', { readOnlyAt: new Date().toISOString() } as never);
    expect(refusal(await add('order-2', key(), {}, 'bob'))).toBe('409 ACCOUNT_READ_ONLY');
    await storage.updateOwner('bob', { readOnlyAt: null, disabledAt: new Date().toISOString() } as never);
    expect(refusal(await add('order-2', key(), {}, 'bob'))).toBe('409 ACCOUNT_DISABLED');
    expect(refusal(await addHostedComputer({ config: { ...config, agentOperatorAnchors: false } as AimeatConfig, storage }, actor, 'alice', 'order-3', { public_key: key() }))).toMatch(/ OPERATOR_ANCHORS_OFF$/);
    // No computer can connect to a node without the connector tunnel: a new order would wait for ever.
    const noTunnel = { config: { ...config, connectTunnelEnabled: false } as AimeatConfig, storage };
    expect(refusal(await addHostedComputer(noTunnel, actor, 'alice', 'order-4', { public_key: key() }))).toMatch(/^503 FEATURE_DISABLED$/);
    expect(refusal(await hostedComputerView(deps, 'alice', 'order-4'))).toMatch(/ NOT_FOUND$/);
    expect(await anchorsOf()).toHaveLength(1);
    expect((await hostedComputersPage(deps, {})).total).toBe(1);
    // An order that ran before the account was closed can still be read and ended.
    await storage.updateOwner('alice', { disabledAt: new Date().toISOString() } as never);
    expect(ok(await endHostedComputer({ config: { ...config, agentOperatorAnchors: false } as AimeatConfig, storage }, actor, 'alice', 'order-1')).view.state).toBe('removed');
  });
});

describe('a new key', () => {
  let made: HostedView;
  let old: string;
  beforeEach(async () => {
    old = key();
    made = ok(await add('order-1', old, { name: 'My agents' })).view;
    await addAgent('worker', made.connector_id);
  });

  it('ends the keys that were on the computer, and its agents wait for the same computer', async () => {
    const next = key();
    const out = ok(await replaceHostedKey(deps, actor, 'alice', 'order-1', next));
    expect([out.view.connector_id, out.view.state, out.view.waiting_agents]).toEqual([made.connector_id, 'waiting', 1]);
    expect(out.view.anchor.name).not.toBe(made.anchor.name);
    expect(await storage.getAgent(made.anchor.gaii)).toBeNull();
    expect((await storage.getAgent(gaiiOf('worker')))?.publicKey).not.toBe('key-worker');
    const [row] = await listConnectors(deps, 'alice');
    expect([row?.id, row?.name, row?.agents, row?.waiting]).toEqual([made.connector_id, 'My agents', [], ['worker']]);
    expect((await acts('replace-key')).map(e => (e.data as any).agents)).toEqual(['worker']);
    const again = ok(await replaceHostedKey(deps, actor, 'alice', 'order-1', next));
    expect(again.changed).toBe(false);
    expect(await anchorsOf()).toEqual([out.view.anchor.name]);
    expect(await acts('replace-key')).toHaveLength(1);
  });

  it('that stopped in the middle is finished by the same call, and the old key works no more', async () => {
    const next = key();
    await expect(replaceHostedKey({ config, storage: stopsAt('createAgent') }, actor, 'alice', 'order-1', next)).rejects.toThrow('the process ended here');
    expect(ok(await hostedComputerView(deps, 'alice', 'order-1')).view.state).toBe('unfinished');
    expect(ok(await replaceHostedKey(deps, actor, 'alice', 'order-1', next)).view.state).toBe('waiting');
    expect(await storage.getAgent(made.anchor.gaii)).toBeNull();
    expect(await anchorsOf()).toHaveLength(1);
    expect((await listConnectors(deps, 'alice'))[0]?.waiting).toEqual(['worker']);
  });

  it('brings back a computer the person removed, and the key they ended is not taken again', async () => {
    const removed = await removeComputer(deps, inPerson('alice'), made.connector_id, { inPerson: true });
    expect(removed.ok).toBe(true);
    expect(await listConnectors(deps, 'alice')).toEqual([]);
    expect(ok(await hostedComputerView(deps, 'alice', 'order-1')).view.state).toBe('detached');
    // The order's own call again gives nothing back to whoever holds the old disk.
    expect(ok(await add('order-1', old)).view.state).toBe('detached');
    expect(refusal(await replaceHostedKey(deps, actor, 'alice', 'order-1', old))).toBe('409 KEY_ENDED');
    expect(await anchorsOf()).toEqual([]);
    expect(ok(await replaceHostedKey(deps, actor, 'alice', 'order-1', key())).view.state).toBe('waiting');
    expect((await listConnectors(deps, 'alice')).map(r => r.id)).toEqual([made.connector_id]);
  });
});

describe('the end of an order', () => {
  it('ends every key on the computer, keeps the agents, and leaves the reference used', async () => {
    const k = key();
    const made = ok(await add('order-1', k)).view;
    await addAgent('worker', made.connector_id);
    await addAgent('elsewhere', 'home-pc');
    await addAgent('worker', made.connector_id, 'bob');
    const out = ok(await endHostedComputer(deps, actor, 'alice', 'order-1'));
    expect([out.view.state, out.changed, out.view.agents]).toEqual(['removed', true, 0]);
    expect(await storage.getAgent(made.anchor.gaii)).toBeNull();
    expect((await storage.getAgent(gaiiOf('worker')))?.publicKey).not.toBe('key-worker');
    expect((await storage.getAgent(gaiiOf('elsewhere')))?.publicKey).toBe('key-elsewhere');
    expect((await storage.getAgent(gaiiOf('worker', 'bob')))?.publicKey).toBe('key-worker');
    expect((await listConnectors(deps, 'alice')).map(r => r.id)).toEqual(['home-pc']);
    expect(ok(await endHostedComputer(deps, actor, 'alice', 'order-1')).changed).toBe(false);
    expect(await acts('remove')).toHaveLength(1);
    expect(refusal(await add('order-1', k))).toBe('409 COMPUTER_REMOVED');
    expect(refusal(await replaceHostedKey(deps, actor, 'alice', 'order-1', key()))).toBe('409 COMPUTER_REMOVED');
    expect(refusal(await endHostedComputer(deps, actor, 'bob', 'order-1'))).toBe('404 NOT_FOUND');
  });

  it('that stopped in the middle is finished by the same call', async () => {
    const made = ok(await add('order-1', key())).view;
    await addAgent('worker', made.connector_id);
    await expect(endHostedComputer({ config, storage: stopsAt('updateAgent') }, actor, 'alice', 'order-1')).rejects.toThrow('the process ended here');
    expect(ok(await endHostedComputer(deps, actor, 'alice', 'order-1')).view.state).toBe('removed');
    expect((await storage.getAgent(gaiiOf('worker')))?.publicKey).not.toBe('key-worker');
    expect(await anchorsOf()).toEqual([]);
  });
});

describe('what the person decides about the computer', () => {
  it('allows no program on it, and may refuse one', async () => {
    const made = ok(await add('order-1', key())).view;
    await addAgent('worker', made.connector_id);
    const hash = 'a'.repeat(64);
    const at = new Date().toISOString();
    await storage.setMemory({ ownerGaii: `alice@${NODE}`, key: 'agents.connectors.registry', visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at, value: {
      connectors: [{ id: made.connector_id, given_name: null, reported_name: 'x', first_seen: 'x', last_seen: 'x', run_modes: null, agents: ['worker'],
        programs: { worker: { hash, status: 'waiting', runner: 'run.cmd', wake: null, source: null, since: null, reported_at: new Date().toISOString() } } }],
      wanted: {},
    } } as never);
    const allowed = await setProgramDecision(deps, { caller: { ...inPerson('alice'), has: () => true } as unknown as CallerContext }, made.connector_id, hash, 'allow');
    expect(allowed).toMatchObject({ ok: false, status: 403, code: 'HOSTED_COMPUTER' });
    expect(await recordProgramDecision(deps, 'alice', made.connector_id, hash, 'allowed')).toBe(false);
    expect(await recordProgramDecision(deps, 'alice', made.connector_id, hash, 'declined')).toBe(true);
  });

  it('names where such a computer is bought only when the operator set the address', async () => {
    expect((await connectorListAnswer(deps, 'alice')).buy_computer_url).toBeNull();
    const selling = { ...config, siteLinks: { ...config.siteLinks, storeComputer: 'https://shop.example/computer' } } as AimeatConfig;
    expect((await connectorListAnswer({ config: selling, storage }, 'alice')).buy_computer_url).toBe('https://shop.example/computer');
  });
});

it('ends the old key also when the person\'s own list does not name the computer', async () => {
  ok(await add('order-1', key()));
  const [old] = await anchorsOf();
  // The list is the person's own record, so an AI of theirs can empty it.
  await storage.deleteMemory(`alice@${NODE}`, 'agents.connectors.registry');
  ok(await replaceHostedKey(deps, actor, 'alice', 'order-1', key()));
  expect(await anchorsOf()).toHaveLength(1);
  expect(await anchorsOf()).not.toContain(old);
  await storage.deleteMemory(`alice@${NODE}`, 'agents.connectors.registry');
  ok(await endHostedComputer(deps, actor, 'alice', 'order-1'));
  expect(await anchorsOf()).toEqual([]);
});

describe('the holder of the computer\'s connection', () => {
  const ghii = `alice@${NODE}`;
  const storeFile = async (ownerGaii: string, html: string) => {
    const at = new Date().toISOString();
    await storage.createStorageFile({ ownerGaii, key: PORTFOLIO_HTML_KEY, visibility: 'owner', mimeType: 'text/html', size: html.length, data: Buffer.from(html), checksum: 'x', tags: [], createdAt: at } as never);
  };

  it('is not an agent of the person: no list, count or step takes it for one', async () => {
    ok(await add('order-1', key()));
    const [holder] = await anchorsOf();
    expect(await mainAiOf(storage, ghii, false, false)).toEqual({ connected: false, agents: 0, chat: false });
    const home = await readHomeState(storage, config, 'alice');
    expect([home.agent, home.initialized]).toEqual([null, false]);
    expect(await ownerAgents(deps, 'alice')).toEqual([]);
    const caller = overviewCallerOf({ ...inPerson('alice'), auth: { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, scopes: [], has: () => true } as unknown as CallerContext);
    const shown = (await readOverview(deps, caller, '7d')).items.filter(i => i.lane === 'agents' || i.lane === 'machines');
    expect(shown.map(i => i.kind)).toEqual(['machine']);
    expect(JSON.stringify(shown)).not.toContain(holder);
    expect(JSON.stringify(await readHomeAgents(deps, 'alice', 0, undefined, { all: true }))).not.toContain(`"${holder}"`);
    expect((await ownStopPicture(deps, { owner: 'alice' })).own).toMatchObject({ running: 0, stopped: 0, agents: [] });
    await addAgent('worker', 'elsewhere');
    expect(await mainAiOf(storage, ghii, false, false)).toMatchObject({ connected: true, agents: 1, latest: { name: 'worker' } });
  });

  it('holds no page of the person, so the page stays when the computer is removed', async () => {
    const { view } = ok(await add('order-1', key()));
    const [holder] = await anchorsOf();
    expect(await portfolioWriteGaii(storage, 'alice', NODE)).toBe(ghii);
    await addAgent('worker', view.connector_id);
    expect(await portfolioWriteGaii(storage, 'alice', NODE)).toBe(gaiiOf('worker'));
    // A page from before the rule is still found, and a newer one under the person comes first.
    expect(await portfolioReadGaiis(storage, 'alice', NODE)).toEqual([gaiiOf('worker'), ghii, gaiiOf(holder)]);
    const at = new Date().toISOString();
    await storage.setMemory({ ownerGaii: ghii, key: 'portfolio.config', value: { enabled: true }, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
    await storeFile(gaiiOf(holder), 'old');
    expect(await resolvePublishedPortfolio(storage, 'alice')).toMatchObject({ ok: true, html: 'old' });
    await storeFile(ghii, 'new');
    expect(await resolvePublishedPortfolio(storage, 'alice')).toMatchObject({ ok: true, html: 'new' });
    ok(await endHostedComputer(deps, actor, 'alice', 'order-1'));
    expect(await resolvePublishedPortfolio(storage, 'alice')).toMatchObject({ ok: true, html: 'new' });
  });
});

it('lists every computer on the node by account, one page at a time', async () => {
  for (const [owner, ref] of [['bob', 'b-1'], ['alice', 'a-2'], ['alice', 'a-1']] as const) ok(await add(ref, key(), {}, owner));
  const one = await hostedComputersPage(deps, { limit: 2 });
  expect([one.total, one.computers.map(c => `${c.owner}/${c.ref}`)]).toEqual([3, ['alice/a-1', 'alice/a-2']]);
  const two = await hostedComputersPage(deps, { limit: 2, cursor: one.next_cursor! });
  expect([two.computers.map(c => `${c.owner}/${c.ref}`), two.next_cursor]).toEqual([['bob/b-1'], null]);
  expect((await hostedComputersPage(deps, { owner: 'bob' })).computers.map(c => c.ref)).toEqual(['b-1']);
  expect((await hostedComputerRecords(storage).list(`bob@${NODE}`)).map(r => r.value.ref)).toEqual(['b-1']);
});
