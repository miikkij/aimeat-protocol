/**
 * @file test/unit/removed-app-tools-gate.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A removed app's tool list comes back with the app (services/app/removed-app-tools.ts), and a
 *   node that asks the owner before something becomes public (publishGate) still asks: an agent without
 *   publish:public that brings the app back, by a publish or a copy, leaves the list closed until the owner
 *   says yes, and what opens then is the content others read before. Also: a publish that lands while the
 *   removal runs, and the readers a shared list comes back to.
 * @usage cd aimeat && pnpm exec vitest run test/unit/removed-app-tools-gate.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial, from the proof tests of the change-prover's run on this change.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AppRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { publishAskOf } from '../../src/services/publish-requests/ask.js';
import { applyAppPublish } from '../../src/services/publish-decisions/internal/apply-app.js';
import type { PublishRequest } from '../../src/services/publish-requests/store.js';
import { listAllOfferings } from '../../src/services/exchange/market.js';
import { reconcileOwnerOfferings } from '../../src/services/exchange/projection.js';
import { forkApp } from '../../src/services/app/lifecycle.js';
import { closeToolsOfRemovedApps } from '../../src/services/app/removed-app-tools.js';
import { publishApp } from '../../src/services/app/publish.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';

const NODE = 'aimeat-removed-gate-001';
const ALICE = `alice@${NODE}`;
const AGENT = `claude#${ALICE}`;
const APP = 'shop.html';
const KEY = `apps.${APP}.tools`;
const SCOPES = ['memory:read', 'memory:write', 'app:write'];
const HTML = '<!doctype html><html><head><title>Shop</title></head><body>Shop</body></html>';
const schema = { type: 'object', properties: { q: { type: 'string' } } };
const list = (words: string, amount: number) => ({ tools: [{ name: 'find', description: words, inputSchema: schema, outputSchema: schema, priceMoney: { amount, currency: 'EUR' }, action_id: 'shop/find', exchange: true }] });
const ALICES = { words: 'The words of Alice.', prices: [2_000_000] };
const CLOSED = { words: null, prices: [] };

let storage: SqliteStorage;
let config: AimeatConfig;
const s = (): Storage => storage as unknown as Storage;
const app = (owner: string, filename: string) => ({
  ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename, versionNumber: 1, forkable: true,
  manifest: { name: 'Shop', description: '', version: '1', category: 'tool', tags: [], authorDisplay: owner, usesCortex: [] },
  mimeType: 'text/html', size: HTML.length, data: Buffer.from(HTML), createdAt: new Date().toISOString(),
}) as unknown as AppRecord;

async function start(publishGate: AimeatConfig['publishGate']): Promise<void> {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:');
  // What a second version owes (a design spec, a data map) is not what this file asks.
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', publishGate, appOwedOnPublish: 'warn' } as AimeatConfig;
  const at = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  }
  await storage.createAgent({ name: 'claude', owner: 'alice', gaii: AGENT, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: at, lastSeen: at } as never);
}
afterEach(() => { setThisNodeId(null); storage.close(); });

const put = async (more: object = {}) => {
  const at = new Date().toISOString();
  await s().setMemory({ key: KEY, ownerGaii: ALICE, value: list('The words of Alice.', 2_000_000), visibility: 'public', tags: ['shop'], ttlHours: null, version: 1, createdAt: at, updatedAt: at, ...more } as never);
};
/** The agent writes the list as REST and MCP let it, naming no other level than the record has. */
const agentWrites = async (tags?: string[]) => {
  const now = (await s().getMemory(ALICE, KEY))!;
  return writeMemoryRecord({ storage: s(), config }, { principal: AGENT, targetGaii: ALICE, scopes: SCOPES, roles: ['agent'] }, {
    key: KEY, value: list('The words of the agent.', 99_000_000), visibility: now.visibility, tags: tags ?? now.tags, tagLimit: true,
    gatePublic: true, ownerScoped: true, pipeline: 'mcp.memory_write',
  } as never);
};
const agentAsk = () => publishAskOf({ storage: s(), config }, callerFromAuth({ sub: AGENT, owner: 'alice', roles: ['agent'], scopes: SCOPES } as never, NODE, s()));
const publishes = async (callerGaii: string) => {
  const out = await publishApp(s(), config, {
    ownerName: 'alice', ownerGhii: ALICE, callerGaii, filename: APP, data: Buffer.from(HTML), mimeType: 'text/html',
    requested: { name: 'Shop', description: 'A shop.' }, source: 'inline', accessCode: { mode: 'carry' },
    publishGate: callerGaii === AGENT ? agentAsk() : null,
  } as never);
  expect(out).not.toHaveProperty('refusal');
  return out;
};
const removed = async () => {
  await s().deleteApp(ALICE, APP);
  await closeToolsOfRemovedApps(s(), config, ALICE, [APP]);
  expect(await publicNow()).toEqual(CLOSED);
};
/** The owner's yes to the request to list the app. */
const ownerApproves = async () => expect(await applyAppPublish({ storage: s(), config }, ALICE, {
  target: { owner: 'alice', filename: APP, version: 1 }, change: { field: 'listing', from: 'unlisted', to: 'listed' },
} as unknown as PublishRequest)).toMatchObject({ ok: true });
/** What everybody reads now: the words of the list when it is public, and the prices on the market. */
const publicNow = async () => {
  const rec = (await s().getMemory(ALICE, KEY))!;
  const words = rec.visibility === 'public' ? (rec.value as ReturnType<typeof list>).tools[0]!.description : null;
  return { words, prices: (await listAllOfferings(s())).filter(o => o.state === 'listed').map(o => o.basePrice) };
};

describe('an agent without publish:public, on a node whose publish gate asks the owner', () => {
  beforeEach(async () => {
    await start('agents-and-apps');
    await s().createApp(app('alice', APP));
    await put();
    await reconcileOwnerOfferings(s(), ALICE, { appId: APP });
    expect(await publicNow()).toEqual(ALICES);
  });

  it('control: its change to the public list of a live app waits for the owner', async () => {
    expect(await agentWrites()).toMatchObject({ ok: true, held: true });
    expect(await publicNow()).toEqual(ALICES);
  });

  it('brings the app back unlisted with its list closed, and the owner\'s yes opens both', async () => {
    await removed();
    expect(await publishes(AGENT)).toMatchObject({ parked: true });
    expect(await publicNow()).toEqual(CLOSED);
    await ownerApproves();
    expect(await publicNow()).toEqual(ALICES);
    expect((await s().getMemory(ALICE, KEY))!.tags).toEqual(['shop']);
  });

  it('does not bring the list back with a copy of an app either', async () => {
    await s().createApp(app('bob', 'stall.html'));
    await removed();
    const out = await forkApp(s(), config, { source: (await s().getAppByOwnerName('bob', 'stall.html'))!, callerOwner: 'alice', callerGhii: ALICE, callerGaii: AGENT, newFilename: APP, publishGate: agentAsk() } as never);
    expect(out).not.toHaveProperty('refusal');
    expect(await publicNow()).toEqual(CLOSED);
    await ownerApproves();
    expect(await publicNow()).toEqual(ALICES);
  });

  it.each([['with the mark left on', undefined], ['with the mark left out', [] as string[]]])(
    'cannot make its own words and price public by changing the closed list, %s', async (_how, tags) => {
      await removed();
      expect(await agentWrites(tags)).toMatchObject({ ok: true });
      await reconcileOwnerOfferings(s(), ALICE);
      expect(await publicNow()).toEqual(CLOSED);
      await publishes(AGENT);
      expect(await publicNow()).toEqual(CLOSED);
      // Alice says yes to the app. She has not seen the changed list, so it does not come with it.
      await ownerApproves();
      expect(await publicNow()).toEqual(CLOSED);
    });

  it('the owner\'s own next version opens the list too, and so does the owner bringing the app back', async () => {
    await removed();
    await publishes(AGENT);
    await publishes(ALICE);
    expect(await publicNow()).toEqual(ALICES);
    await removed();
    await publishes(ALICE);
    expect(await publicNow()).toEqual(ALICES);
  });
});

describe('a node that asks nobody', () => {
  beforeEach(() => start('off'));

  it('gives back a list that was changed while it was closed, with the change', async () => {
    await put();
    await closeToolsOfRemovedApps(s(), config, ALICE, [APP]);
    expect(await agentWrites([])).toMatchObject({ ok: true });
    await reconcileOwnerOfferings(s(), ALICE);
    expect(await publicNow()).toEqual(CLOSED);
    await publishes(AGENT);
    expect(await publicNow()).toEqual({ words: 'The words of the agent.', prices: [99_000_000] });
  });

  const shape = async () => { const r = (await s().getMemory(ALICE, KEY))!; return { visibility: r.visibility, groupId: r.groupId ?? null, workspaceRef: r.workspaceRef ?? null, tags: r.tags }; };

  it('a list shared with a workspace comes back to it, and one shared with a group to the owner\'s side', async () => {
    for (const [more, after] of [
      [{ visibility: 'workspace', workspaceRef: 'org1/ws1' }, { visibility: 'workspace', groupId: null, workspaceRef: 'org1/ws1', tags: ['shop'] }],
      [{ visibility: 'group', groupId: 'g1' }, { visibility: 'owner', groupId: null, workspaceRef: null, tags: ['shop'] }],
    ] as const) {
      await put(more);
      await closeToolsOfRemovedApps(s(), config, ALICE, [APP]);
      expect((await shape()).visibility).toBe('owner');
      await publishes(ALICE);
      expect(await shape()).toEqual(after);
      await s().deleteApp(ALICE, APP);
      await s().deleteMemory(ALICE, KEY);
    }
  });

  it('a publish that lands while the removal closes the list keeps the list of the live app', async () => {
    await put();
    const real = storage.getAppByOwnerName.bind(storage);
    let once = true;
    storage.getAppByOwnerName = (async (...a: Parameters<typeof real>) => {
      const row = await real(...a);
      if (once) { once = false; await publishes(ALICE); }
      return row;
    }) as never;
    await closeToolsOfRemovedApps(s(), config, ALICE, [APP]);
    expect(await s().getAppByOwnerName('alice', APP)).toBeTruthy();
    expect(await shape()).toMatchObject({ visibility: 'public', tags: ['shop'] });
    expect((await publicNow()).prices).toEqual([2_000_000]);
  });
});
