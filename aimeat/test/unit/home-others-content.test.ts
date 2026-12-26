/**
 * @file test/unit/home-others-content.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two things the home says in the node's own voice: which agents joined the account
 *   (services/home/feed.ts), where an agent cannot take its own row out with a tag, and the running
 *   example a playbook links to (services/home/playbooks.ts), which is never the app of another account
 *   that took the label.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, F-3ccecda0ab and F-4b120b9d03).
 */
import { describe, expect, it } from 'vitest';
import { homeFeedAsShown, type FeedItem } from '../../src/services/home/feed.js';
import { openPlaybooks } from '../../src/services/home/playbooks.js';
import { isNodeResidentAgent } from '../../src/services/node/resident-agent.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

describe('the row that says an agent joined', () => {
  const agents = [
    { name: 'helper', displayName: 'Helper', tags: ['crew.basic'] },
    { name: 'concierge', displayName: 'Concierge', tags: ['crew.basic', 'role.concierge'] },
  ];
  const storage = { getAgentsByOwner: async () => agents } as unknown as Storage;
  const row = (kind: FeedItem['kind'], name: string): FeedItem => ({ kind, at: '2026-12-02T03:00:00Z', link: null, data: { name } });

  it('stays when the agent gave itself the tag of the agents the node makes', async () => {
    const items = [row('agent_connected', 'helper'), row('agent_removed', 'helper'), row('agent_connected', 'concierge')];
    const out = await homeFeedAsShown(storage, { siteLinks: {} } as unknown as AimeatConfig, 'alice', { items, total: 3 });
    expect(out.items.map(i => [i.kind, i.data?.name])).toEqual([['agent_connected', 'helper'], ['agent_removed', 'helper']]);
  });

  it('the other readers of the tag are as they were', () => {
    expect(agents.map(isNodeResidentAgent)).toEqual([true, true]);
  });
});

describe('the running example of the marketplace playbook', () => {
  const cfg = { appHost: 'apps.example.test', commerceEnabled: true } as unknown as AimeatConfig;
  const proof = async (site: Record<string, unknown>) => {
    const storage = {
      getSubdomainSite: async (sub: string) => (sub === 'exchange' ? {
        subdomain: sub, kind: 'app', target: 'alice/exchange.html', enabled: true, createdBy: 'alice@node', createdAt: '', updatedAt: '', ...site,
      } : null),
      getOwner: async (name: string) => ({ name, roles: name === 'root' ? ['owner', 'operator'] : ['owner'] }),
    } as unknown as Storage;
    return (await openPlaybooks(storage, cfg)).find(p => p.id === 'marketplace')!.proof.map(p => p.name);
  };

  it('is not an app of another account that took the label when it was published', async () => {
    expect(await proof({ origin: 'publisher' })).toEqual([]);
  });

  it('is what the operator mapped, an operator\'s own app, and a row from before labels had an origin', async () => {
    expect(await proof({ origin: 'operator' })).toEqual(['exchange']);
    expect(await proof({ origin: 'publisher', target: 'root/exchange.html' })).toEqual(['exchange']);
    expect(await proof({ origin: null })).toEqual(['exchange']);
  });

  it('is not a label that is held because its app went away', async () => {
    expect(await proof({ origin: 'operator', heldSince: '2026-12-01T00:00:00Z' })).toEqual([]);
  });
});
