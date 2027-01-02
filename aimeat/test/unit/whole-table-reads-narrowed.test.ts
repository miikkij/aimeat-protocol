/**
 * @file test/unit/whole-table-reads-narrowed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Four places read a whole table to answer about one agent, one owner or one app: an agent's
 *   count of published actions, the portal's prompt, an owner's EXCHANGE listings and an app's own address.
 *   Each now reads what it needs. Every case computes the answer the whole-table read gave, on the same
 *   data, and compares; then it checks that the whole table is not read.
 * @usage cd aimeat && pnpm exec vitest run test/unit/whole-table-reads-narrowed.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { agentsRouter } from '../../src/routes/agents.js';
import { portalRouter } from '../../src/routes/portal.js';
import { clearCache } from '../../src/services/cache.js';
import { reconcileOwnerOfferings } from '../../src/services/exchange/projection.js';
import { ensureAppSubdomain } from '../../src/services/subdomain/names.js';
import { standingActions, standingAgents } from '../../src/storage/withheld.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import type { AimeatConfig } from '../../src/config.js';
import type { SubdomainSiteRecord } from '../../src/storage/interface.js';

let node: AdminNode;
const now = new Date().toISOString();

const action = (id: string, providerGaii: string, visibility?: 'private' | 'public') => node.storage.createAction({
  id, providerGaii, displayName: id, description: id, inputSchema: {}, outputSchema: {}, pricing: { tollMorsels: 0 },
  tags: [], createdAt: now, updatedAt: now, ...(visibility ? { visibility } : {}),
});

beforeAll(async () => {
  node = await startAdminNode('narrowed', (config, storage) => [agentsRouter(config, storage), portalRouter(config, storage)]);
});
afterAll(async () => { await node.stop(); });
beforeEach(() => { clearCache(); });
afterEach(() => { vi.restoreAllMocks(); setWithheldState([], []); });

describe('what an agent and the portal count', () => {
  let scribe: string;
  let namesake: string;

  beforeAll(async () => {
    scribe = await node.addAgent('scribe', 'alice');
    namesake = await node.addAgent('scribe', 'bob');
    await action('open-1', scribe);
    await action('open-2', scribe, 'public');
    await action('open-3', scribe);
    await action('own-1', scribe, 'private');
    await action('bob-1', namesake);
  });

  /** actions_published as it was counted from every action of the node. */
  const counted = async (gaii: string) =>
    standingActions(await node.storage.listActions()).filter(a => a.providerGaii === gaii).length;
  const published = async (gaii: string) => {
    const res = await node.call('GET', `/v1/agents/${encodeURIComponent(gaii)}`, node.aliceToken);
    expect(res.status, res.text).toBe(200);
    return res.body.data.actions_published as number;
  };

  it('an agent\'s published actions: its own, none that is private, none of a namesake', async () => {
    expect(await counted(scribe)).toBe(3);
    expect(await published(scribe)).toBe(3);
    expect(await published(namesake)).toBe(await counted(namesake));
    const whole = vi.spyOn(node.storage, 'listActions');
    await published(scribe);
    expect(whole).not.toHaveBeenCalled();
  });

  it('an action a moderator decided against is not counted', async () => {
    setWithheldState([], [{ targetType: 'action', targetId: `${scribe}::open-2` }]);
    expect(await counted(scribe)).toBe(2);
    expect(await published(scribe)).toBe(2);
  });

  it('the portal\'s prompt names the same two counts, and the next request reads neither table', async () => {
    await node.storage.upsertSystemPrompt({
      id: 'platform-app-builder', group: 'platform', name: 'app-builder', description: '', active: true, version: 1,
      content: 'agents={{agent_count}} actions={{action_count}}.', variables: [], usedIn: [], updatedAt: now, updatedBy: 'op',
    });
    const expected = `agents=${standingAgents(await node.storage.listAgents()).length} actions=${standingActions(await node.storage.listActions()).length}.`;
    const agents = vi.spyOn(node.storage, 'listAgents');
    const actions = vi.spyOn(node.storage, 'listActions');
    for (let i = 0; i < 3; i++) {
      const res = await node.call('GET', '/v1/portal/prompt/claude-free', node.aliceToken);
      expect(res.status, res.text).toBe(200);
      expect(res.text).toContain(expected);
    }
    expect([agents.mock.calls.length, actions.mock.calls.length]).toEqual([1, 1]);
  });
});

describe('an owner\'s EXCHANGE listings', () => {
  const schema = { type: 'object', properties: { q: { type: 'string' } } };
  const offer = (id: string) => ({
    id, title: id, ask: id, visibility: 'public', exchange: true, tollMorsels: 2, inputSchema: schema, outputSchema: schema,
    deliverable: { format: 'json', sample: 'untested' },
  });
  const write = (ownerGaii: string, key: string, value: unknown) => node.storage.setMemory({
    key, ownerGaii, value, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  });

  it('come from the owner\'s own agents, and no other agent of the node is read', async () => {
    const mine = await node.addAgent('seller', 'alice');
    const theirs = await node.addAgent('seller', 'bob');
    await node.addAgent('only-bobs', 'bob');
    await write(mine, 'agents.seller.offers', { version: 1, offers: [offer('translate')] });
    await write(theirs, 'agents.seller.offers', { version: 1, offers: [offer('bobs-offer')] });
    const tool = (name: string, agent: string) => ({ name, agent, inputSchema: schema, outputSchema: schema, price: { morsels: 2 }, exchange: true });
    const alice = `alice@${node.nodeId}`;
    await write(alice, 'apps.shop.html.tools', { version: 1, tools: [tool('mine', 'seller'), tool('not-mine', 'only-bobs')] });

    const whole = vi.spyOn(node.storage, 'listAgents');
    const report = await reconcileOwnerOfferings(node.storage, alice);
    const of = (act: string) => report.changes.filter(c => c.action === act).map(c => c.reason ? `${c.label} ${c.reason}` : c.label).sort();
    expect(of('created')).toEqual(['seller:mine', 'seller:translate']);
    expect(of('skipped')).toEqual(['shop.html/not-mine ASSIGNEE_NOT_FOUND']);
    expect(whole).not.toHaveBeenCalled();
  });
});

describe('an app\'s own address', () => {
  const config = () => ({ ...node.config, baseUrl: 'https://node.test', appHost: 'apps.node.test' }) as AimeatConfig;
  const site = (subdomain: string, over: Partial<SubdomainSiteRecord>) => node.storage.createSubdomainSite({
    subdomain, kind: 'app', target: 'bob/other.html', enabled: true, createdBy: `bob@${node.nodeId}`, createdAt: now, updatedAt: now, origin: 'publisher', ...over,
  });
  const ask = (file: string) => ensureAppSubdomain(node.storage, config(), 'alice', file);

  it('a new app takes the first free label, the next opens answer it, and no list of all labels is read', async () => {
    await site('garden', {});
    await site('alice-garden', { kind: 'redirect', target: 'https://elsewhere.test/' });
    const whole = vi.spyOn(node.storage, 'listSubdomainSites');
    expect(await ask('garden.html')).toBe('garden-2');
    expect(await ask('garden.html')).toBe('garden-2');
    expect(whole).not.toHaveBeenCalled();
  });

  it('a label the operator turned off leaves the app without one, and no second label is made', async () => {
    await site('weather', { target: 'alice/weather.html', enabled: false });
    expect(await ask('weather.html')).toBeNull();
    expect((await node.storage.listSubdomainSites()).filter(s => s.target === 'alice/weather.html')).toHaveLength(1);
  });

  it('a redirect whose target is written as the app\'s is not the app\'s label', async () => {
    await site('odd', { kind: 'redirect', target: 'alice/odd-one.html' });
    expect(await ask('odd-one.html')).toBe('odd-one');
  });

  it('an app that comes back has its held label again, and the redirect that leads to it loses its mark', async () => {
    await site('diary', { target: 'alice/diary.html', heldSince: now });
    await site('my-diary', { kind: 'redirect', target: 'https://diary.apps.node.test/', origin: 'operator', heldSince: now });
    await site('unrelated', { kind: 'redirect', target: 'https://gone.apps.node.test/', origin: 'operator', heldSince: now });
    expect(await ask('diary.html')).toBe('diary');
    const held = async (label: string) => (await node.storage.getSubdomainSite(label))?.heldSince ?? null;
    expect([await held('diary'), await held('my-diary'), await held('unrelated')]).toEqual([null, null, now]);
  });
});
