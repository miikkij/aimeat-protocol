/**
 * @file test/unit/operator-service-read-log.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person's feed line when an operator service's agent reads their entries with
 *   memory:read-as-owner (services/operator-services/read-log.ts), on the real SQLite store and the real
 *   ledger (security review, item 49.5).
 *     - One line per call: one entry by its key, a list with the count and a few keys.
 *     - The same call again within the window is one line with its count, and what is past the first
 *       lines of a window is one line, with no read left out of the counts.
 *     - The kind holds a fifth of the feed's window, so the account's other events stay.
 *     - KEPT: the person's own agent, the person, an app grant, the agent's own records and public ones
 *       write nothing; nor does an account whose erasure runs.
 * @usage pnpm exec vitest run test/unit/operator-service-read-log.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 49.5).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, AgentRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestContext, noteCurrentTool } from '../../src/utils/request-context.js';
import { complete, reserve } from '../../src/services/operator-services-record/ledger.js';
import { proofOf } from '../../src/services/operator-services-record/proof.js';
import { ownerScopeView, ownerScopeViewAdmitting } from '../../src/services/owner-scope/scope-read.js';
import { recordAccountEvent } from '../../src/services/account/events.js';
import {
  flushServiceReads, holdServiceReadsForErasure, initServiceReadLog, noteServiceRead, shutdownServiceReadLog, SERVICE_READ_KIND,
} from '../../src/services/operator-services/read-log.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
const DESK = `desk-helper#${ALICE}`;
const SCOUT = `scout#${ALICE}`;

let storage: Storage;
let config: AimeatConfig;
let calls = 0;

/** One HTTP request that runs the tool `tool` and is given these records. */
function call(principal: string, keys: string[], tool = 'aimeat_memory_read', visibility = 'private', ownerGaii = ALICE): void {
  requestContext.run({ requestId: `r${++calls}`, route: 'POST /v1/mcp' }, () => {
    noteCurrentTool(tool);
    ownerScopeView(keys.map((key) => ({ key, ownerGaii, visibility })), principal, true);
  });
}
const lines = async () => (await storage.listAccountEvents({ ownerGhii: ALICE, limit: 200 })).filter((e) => e.kind === SERVICE_READ_KIND).reverse();

async function makeAgent(name: string): Promise<AgentRecord> {
  const at = new Date().toISOString();
  const agent = { gaii: `${name}#${ALICE}`, name, owner: 'alice', publicKey: `pk-${name}`, capabilities: ['memory'], model: 'm', status: 'active', createdAt: at, updatedAt: at, lastSeen: at, trustScore: 50, morselBalance: 0, scopes: ['memory:read'] };
  await storage.createAgent(agent as never);
  return (await storage.getAgent(agent.gaii))!;
}

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = {
    ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', accountEventWindow: 50,
    operatorServices: [{ id: 'desk-helper', display_name: 'Desk Helper', credential_agent: 'desk-service', scopes: ['memory:read', 'memory:read-as-owner'], enabled: true }],
  } as unknown as AimeatConfig;
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk-alice', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  const desk = await makeAgent('desk-helper');
  await makeAgent('scout');
  await reserve(storage, NODE, 'desk-helper', 'alice', DESK, 'n1', `desk-service#op@${NODE}`);
  await complete(storage, NODE, 'desk-helper', 'alice', 'n1', proofOf(desk), ['memory:read', 'memory:read-as-owner']);
  initServiceReadLog(storage, config);
});
afterEach(async () => { await shutdownServiceReadLog(); vi.useRealTimers(); });

describe('item 49.5: a line per call', () => {
  it('one entry is named by its key, with the service, the agent and the call', async () => {
    call(DESK, ['notes.salary']);
    await flushServiceReads();
    const [line, ...more] = await lines();
    expect(more).toEqual([]);
    expect(line).toMatchObject({
      actorGaii: DESK, subject: 'desk-helper', link: 'https://node.test/v1/profile?tab=agents&agent=desk-helper',
      data: { service: 'desk-helper', service_name: 'Desk Helper', name: 'desk-helper', key: 'notes.salary', count: '1', times: '1', call: 'tool aimeat_memory_read' },
    });
  });

  it('a list is one line with the count and three keys, however many pages of rows the call asked about', async () => {
    requestContext.run({ requestId: 'page', route: 'GET /v1/memory' }, () => {
      noteServiceRead(DESK, ['a', 'b', 'c'].map((key) => ({ key, ownerGaii: ALICE, visibility: 'private' })));
      noteServiceRead(DESK, ['c', 'd', 'e'].map((key) => ({ key, ownerGaii: SCOUT, visibility: 'owner' })));
    });
    await flushServiceReads();
    expect((await lines()).map((l) => l.data)).toEqual([
      { service: 'desk-helper', service_name: 'Desk Helper', name: 'desk-helper', keys: 'a, b, c', count: '5', times: '1', call: 'GET /v1/memory' },
    ]);
  });

  it('the view that admits organism records notes them too', async () => {
    await ownerScopeViewAdmitting(storage, [{ key: 'k', ownerGaii: ALICE, visibility: `organism:x` }], DESK, true);
    await flushServiceReads();
    expect((await lines()).map((l) => l.data.key)).toEqual(['k']);
  });

  it('the same entry read again within ten minutes is one more line with its count', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    for (let i = 0; i < 40; i++) {
      call(DESK, ['notes.salary']);
      await flushServiceReads();
      vi.setSystemTime(Date.now() + 1000);
    }
    expect(await lines()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
    await flushServiceReads();
    expect((await lines()).map((l) => [l.data.key, l.data.times])).toEqual([['notes.salary', '1'], ['notes.salary', '39']]);
    call(DESK, ['notes.salary']);
    await flushServiceReads();
    expect(await lines()).toHaveLength(3);
  });

  it('past the first twenty different calls of a window, the rest is one line that counts them all', async () => {
    config.accountEventWindow = 500;
    for (let i = 0; i < 300; i++) call(DESK, [`k${i}`]);
    await flushServiceReads();
    expect(await lines()).toHaveLength(20);
    await shutdownServiceReadLog();
    const all = await lines();
    expect(all).toHaveLength(21);
    expect(all[20].data).toMatchObject({ keys: 'k20, k21, k22', count: '280', times: '280' });
  });
});

describe('item 49.5: the log stays bounded and the account\'s other events stay', () => {
  it('the kind holds a fifth of the window; the older lines are in the archive', async () => {
    for (let i = 0; i < 30; i++) await recordAccountEvent(storage, { ownerGhii: ALICE, kind: 'app_published', data: { name: `app-${i}` } }, config);
    for (let i = 0; i < 20; i++) call(DESK, [`k${i}`]);
    await flushServiceReads();
    const kinds = (await storage.listAccountEvents({ ownerGhii: ALICE, limit: 200 })).map((e) => e.kind);
    expect(kinds.filter((k) => k === SERVICE_READ_KIND)).toHaveLength(10);
    expect(kinds.filter((k) => k === 'app_published')).toHaveLength(30);
    expect((await storage.listAccountEventArchive({ ownerGhii: ALICE, limit: 200 })).filter((e) => e.kind === SERVICE_READ_KIND)).toHaveLength(10);
  });
});

describe('KEPT: who writes nothing', () => {
  it('the person\'s own agent, the person and an app grant', async () => {
    call(SCOUT, ['notes.salary']);
    call(ALICE, ['notes.salary']);
    await shutdownServiceReadLog();
    expect(await storage.listAccountEvents({ ownerGhii: ALICE, limit: 200 })).toEqual([]);
  });

  it('the agent\'s own records, public records, and a view of a reader that does not read as the owner', async () => {
    call(DESK, ['mine'], 'aimeat_memory_list', 'private', DESK);
    call(DESK, ['front-page'], 'aimeat_memory_list', 'public');
    ownerScopeView([{ key: 'k', ownerGaii: ALICE, visibility: 'owner' }], DESK, false);
    await shutdownServiceReadLog();
    expect(await lines()).toEqual([]);
  });

  it('a person\'s own agent that has a service\'s name, but not its proof', async () => {
    await storage.deleteAgent(DESK);
    await makeAgent('desk-helper').then(async (a) => { await storage.updateAgent(a.gaii, { publicKey: 'pk-own' } as never); });
    call(DESK, ['notes.salary']);
    await shutdownServiceReadLog();
    expect(await lines()).toEqual([]);
  });

  it('an account whose erasure runs: what waited is dropped, and nothing new is noted', async () => {
    call(DESK, ['before']);
    const release = await holdServiceReadsForErasure({ name: 'alice', ghii: ALICE });
    call(DESK, ['during']);
    await flushServiceReads(true);
    expect(await lines()).toEqual([]);
    release();
    call(DESK, ['after']);
    await flushServiceReads();
    expect((await lines()).map((l) => l.data.key)).toEqual(['after']);
  });
});
