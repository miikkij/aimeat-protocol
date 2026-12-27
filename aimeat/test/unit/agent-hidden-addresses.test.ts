/**
 * @file test/unit/agent-hidden-addresses.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description visibility.hide_unlisted_agents on: the addresses that take an agent's address outside
 *   /v1/agents (saving a contact, presence) answer a hidden agent as one that does not exist, the
 *   public records the node keeps about it are not there for a stranger, and the node's operator is no
 *   stranger to it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-hidden-addresses.test.ts
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { withoutHiddenAgents } from '../../src/services/known/agent-records.js';
import { agentHiddenFrom } from '../../src/services/known/agent.js';
import { addContact } from '../../src/services/contact/contacts.js';
import { blockContact } from '../../src/services/contact/block.js';
import { classifyMember } from '../../src/services/conversation/group-manage.js';
import { sendDirectMessage } from '../../src/services/message/send.js';
import { presence } from '../../src/services/contact/presence.js';
import { presenceRouter } from '../../src/routes/presence.js';

const NODE = 'unit-node';
const config = { nodeId: NODE, baseUrl: 'http://localhost', hideUnlistedAgents: true } as unknown as AimeatConfig;
const HIDDEN = `hidden#alice@${NODE}`;
const MISSING = `nosuch#alice@${NODE}`;
const now = new Date().toISOString();
let sqlite: SqliteStorage;
let storage: Storage;
let server: Server | undefined;

beforeEach(async () => {
  sqlite = new SqliteStorage(':memory:');
  storage = sqlite as unknown as Storage;
  for (const [name, roles] of [['alice', ['owner']], ['carol', ['owner']], ['oper', ['owner', 'operator']]] as const) {
    await storage.createOwner({ name, displayName: name, publicKey: 'dGVzdA==', roles: [...roles], createdAt: now });
  }
  await storage.createAgent({
    name: 'hidden', owner: 'alice', gaii: HIDDEN, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
    tags: ['unlisted'], createdAt: now, lastSeen: now,
  } as unknown as AgentRecord);
});
afterEach(async () => {
  presence.stop();
  await new Promise<void>(done => { if (server) server.close(() => done()); else done(); });
  server = undefined;
  await sqlite.close();
});

const carol = { principal: `carol@${NODE}`, auth: { sub: 'carol', owner: 'carol', roles: ['owner'] } };
const oper = { principal: `oper@${NODE}`, auth: { sub: 'oper', owner: 'oper', roles: ['owner', 'operator'] } };
const agent = async () => (await storage.getAgent(HIDDEN))!;

describe('a hidden agent and a stranger', () => {
  it('saving it as a contact answers as for an agent that does not exist', async () => {
    expect(await agentHiddenFrom(storage, config, await agent(), carol as never)).toBe(true);
    const answer = (id: string) => addContact(storage, config, carol.principal, { contact_id: id })
      .then(() => 'saved', (e: { status?: number; statusCode?: number; code?: string }) => `${e.status ?? e.statusCode} ${e.code}`);
    const missing = await answer(MISSING);
    const real = await answer(HIDDEN);
    const stillHidden = await agentHiddenFrom(storage, config, await agent(), carol as never);
    expect({ real, stillHidden }).toEqual({ real: missing, stillHidden: true });
  });

  it('its presence answers as for an agent that does not exist', async () => {
    presence.init(config, storage, new Map());
    const app = express();
    app.use((req, _res, next) => { (req as unknown as { auth: unknown }).auth = { ...carol.auth, scopes: ['social:read'] }; next(); });
    app.use(presenceRouter(config, storage));
    server = app.listen(0);
    await new Promise(r => server!.once('listening', r));
    const at = async (id: string) => {
      const r = await fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/v1/presence/${encodeURIComponent(id)}`);
      const b = await r.json() as { data?: { status: string; since: string | null } };
      return { http: r.status, status: b.data?.status, since: b.data?.since };
    };
    const missing = await at(MISSING);
    expect(missing.http).toBe(200);
    expect(await at(HIDDEN)).toEqual(missing);
  });
});

describe('a hidden agent and the other places that take its address', () => {
  it('a block and a group answer as for an agent that does not exist', async () => {
    const same = (text: string | undefined) => text?.replaceAll('hidden', 'X').replaceAll('nosuch', 'X');
    const blocks = await Promise.all([HIDDEN, MISSING].map(id => blockContact({ storage, config }, carol.principal, id)));
    expect(blocks.map(b => (b.ok ? 'blocked' : `${b.code} ${same(b.message)}`))[0]).toBe(blocks.map(b => (b.ok ? 'blocked' : `${b.code} ${same(b.message)}`))[1]);
    expect(blocks[0]!.ok).toBe(false);
    const members = await Promise.all([HIDDEN, MISSING].map(id => classifyMember({ storage, config, peers: new Map() } as never, carol.principal, id)));
    expect(members.map(m => `${m.result} ${m.result === 'refused' ? `${m.code} ${same(m.message)}` : ''}`)[0])
      .toBe(members.map(m => `${m.result} ${m.result === 'refused' ? `${m.code} ${same(m.message)}` : ''}`)[1]);
    expect(members[0]!.result).toBe('refused');
  });

  it('a stranger who saves its owner stays a stranger; one its owner or the agent accepted does not', async () => {
    await addContact(storage, config, carol.principal, { contact_id: `alice@${NODE}` });
    const hidden = async (who: unknown) => agentHiddenFrom(storage, config, await agent(), who as never);
    expect(await hidden(carol)).toBe(true);
    await storage.setContactState(`alice@${NODE}`, carol.principal, 'pending');
    expect(await hidden(carol), 'a request the owner has not answered').toBe(true);
    await storage.settleContactState(HIDDEN, carol.principal, 'accepted');
    expect(await hidden(carol), 'the agent wrote to her').toBe(false);
    const dan = { principal: 'dan@elsewhere' };
    expect(await hidden(dan)).toBe(true);
    await storage.settleContactState(`alice@${NODE}`, dan.principal, 'accepted');
    expect(await hidden(dan)).toBe(false);
    expect(await hidden({ principal: 'oper@elsewhere' }), 'a namesake of the operator on another node').toBe(true);
  });
});

describe('the public records the node keeps about a hidden agent', () => {
  const owner = `alice@${NODE}`;
  const about = [
    { ownerGaii: HIDDEN, key: 'agent.avatar' },
    { ownerGaii: owner, key: 'agents.hidden.statistics.performance' },
    { ownerGaii: owner, key: 'agents.hidden.statistics.reviews' },
  ];
  // Published by the agent or its owner, or not about an agent at all.
  const others = [
    { ownerGaii: HIDDEN, key: 'notes.published' },
    { ownerGaii: owner, key: 'agent.avatar' },
    { ownerGaii: owner, key: 'agents.other.statistics.performance' },
  ];
  const read = (who: unknown, hide = true) =>
    withoutHiddenAgents(storage, { ...config, hideUnlistedAgents: hide }, [...about, ...others], who as never);

  it('a stranger and a caller signed out do not meet them, and read what was published', async () => {
    expect(await read(carol)).toEqual(others);
    expect(await read(null)).toEqual(others);
  });

  it('the owner, the operator and a node that hides nothing read them all', async () => {
    const alice = { principal: owner, auth: { sub: 'alice', owner: 'alice', roles: ['owner'] } };
    expect(await read(alice)).toEqual([...about, ...others]);
    expect(await read(oper)).toEqual([...about, ...others]);
    expect(await read(carol, false)).toEqual([...about, ...others]);
  });
});

describe('a hidden agent and the operator', () => {
  it('the operator, who reads the agent, can also write to it', async () => {
    expect(await agentHiddenFrom(storage, config, await agent(), oper as never)).toBe(false);
    const send = (hide: boolean) => sendDirectMessage({ config: { ...config, hideUnlistedAgents: hide }, storage, peers: new Map() },
      { senderGhii: oper.principal, recipientGhii: HIDDEN, body: 'About your agent' } as never);
    const on = await send(true);
    const off = await send(false);
    expect(off.ok).toBe(true);
    expect(on.ok ? 'sent' : on.code).toBe('sent');
  });
});
