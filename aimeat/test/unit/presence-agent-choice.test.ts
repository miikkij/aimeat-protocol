/**
 * @file test/unit/presence-agent-choice.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent's presence follows its owner's choice (services/contact/presence.ts), on real SQLite
 *   storage: getVisible and hiddenAgents per choice and per viewer, an account that never chose, the
 *   number of reads for a long list, a read that fails, and two surfaces that ask hiddenAgents and that
 *   test/e2e-agent-presence-choice.ts does not read: the discovery source and an app's instances.
 * @structure PresenceTracker: who sees an agent · the reads · the surfaces (the module's `presence`)
 * @usage cd aimeat && pnpm exec vitest run test/unit/presence-agent-choice.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { PRESENCE_CONFIG_KEY, PresenceTracker, presence, presenceViewer } from '../../src/services/contact/presence.js';
import { createAgentsSource } from '../../src/services/discovery/internal/sources/agents-source.js';
import { appAgentInstances } from '../../src/services/app/agent-deploy.js';
import type { AimeatConfig } from '../../src/config.js';
import type { AgentRecord, MemoryRecord, Storage } from '../../src/storage/interface.js';
import type { DiscoveryContext } from '../../src/services/discovery/types.js';

const NODE = 'node-a';
const config = { nodeId: NODE } as unknown as AimeatConfig;
const now = new Date().toISOString();
const created = '2026-01-01T00:00:00.000Z';
const ghii = (name: string) => `${name}@${NODE}`;
const gaii = (agent: string, owner: string) => `${agent}#${owner}@${NODE}`;

const open: SqliteStorage[] = [];
const trackers: PresenceTracker[] = [];
afterEach(async () => {
  presence.stop();
  while (trackers.length) trackers.pop()!.stop();
  while (open.length) await open.pop()!.close();
});

async function store(): Promise<Storage> {
  const s = new SqliteStorage(':memory:');
  open.push(s);
  return s as unknown as Storage;
}

function tracker(storage: Storage, t = new PresenceTracker()): PresenceTracker {
  t.init(config, storage, new Map());
  trackers.push(t);
  return t;
}

const agent = (s: Storage, name: string, owner: string) => s.createAgent({
  name, owner, gaii: gaii(name, owner), publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: created, lastSeen: now,
} as unknown as AgentRecord);

/** A choice as an account's record holds it, written past the tracker, so its cache does not have it. */
const chose = (s: Storage, owner: string, value: Record<string, string>) => s.setMemory({
  key: PRESENCE_CONFIG_KEY, ownerGaii: ghii(owner), value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
} as MemoryRecord);

/** `s` with `owner` having one conversation, with `peer`. */
const talksWith = (s: Storage, owner: string, peer: string): Storage => new Proxy(s, {
  get: (target, key) => key === 'listConversations'
    ? async (who: string) => (who === ghii(owner) ? [{ peerGhii: ghii(peer) }] : [])
    : Reflect.get(target, key).bind?.(target) ?? Reflect.get(target, key),
});

describe('who sees an agent', () => {
  const worker = gaii('worker', 'alice');
  const others = [ghii('bob'), gaii('helper', 'bob'), 'visitor@node-b'];
  const own = [ghii('alice'), gaii('second', 'alice')];

  it('an account that never chose: everybody', async () => {
    const s = await store();
    await agent(s, 'worker', 'alice');
    const t = tracker(s);
    for (const viewer of [...others, ...own]) {
      expect((await t.getVisible(viewer, worker)).status).toBe('away');
      expect((await t.hiddenAgents(viewer, [worker])).size).toBe(0);
    }
    expect((await t.hiddenAgents(null, [worker])).size).toBe(0);
  });

  it('nobody and invisible: the owner and the owner\'s agents only', async () => {
    for (const [choice, status] of [[{ visibility: 'nobody' }, 'unknown'], [{ status: 'invisible' }, 'offline']] as const) {
      const s = await store();
      await agent(s, 'worker', 'alice');
      await chose(s, 'alice', choice);
      const t = tracker(s);
      for (const viewer of others) {
        expect(await t.getVisible(viewer, worker)).toEqual({ ghii: worker, status, since: null });
        expect([...await t.hiddenAgents(viewer, [worker])]).toEqual([worker]);
      }
      expect([...await t.hiddenAgents(null, [worker])]).toEqual([worker]);
      for (const viewer of own) {
        expect(await t.getVisible(viewer, worker)).toEqual({ ghii: worker, status: 'away', since: now });
        expect((await t.hiddenAgents(viewer, [worker])).size).toBe(0);
      }
    }
  });

  it('contacts: the person the owner has a conversation with, and nobody else', async () => {
    const s = talksWith(await store(), 'alice', 'carol');
    await agent(s, 'worker', 'alice');
    await chose(s, 'alice', { visibility: 'contacts' });
    const t = tracker(s);
    expect((await t.getVisible(ghii('carol'), worker)).status).toBe('away');
    expect((await t.hiddenAgents(ghii('carol'), [worker])).size).toBe(0);
    expect((await t.getVisible(ghii('bob'), worker)).status).toBe('unknown');
    for (const viewer of [ghii('bob'), null]) expect((await t.hiddenAgents(viewer, [worker])).has(worker)).toBe(true);
  });

  it('a choice whose record is archived still holds', async () => {
    const s = await store();
    await agent(s, 'worker', 'alice');
    await chose(s, 'alice', { visibility: 'nobody' });
    expect(await s.archiveMemoryByKey(PRESENCE_CONFIG_KEY, { archivedRoot: PRESENCE_CONFIG_KEY, archivedBy: ghii('alice'), archivedAt: now })).toBe(1);
    expect((await tracker(s).hiddenAgents(ghii('bob'), [worker])).has(worker)).toBe(true);
  });

  it('an account of the same name on another node is not the owner', async () => {
    const s = await store();
    await agent(s, 'worker', 'alice');
    await chose(s, 'alice', { visibility: 'nobody' });
    expect((await tracker(s).hiddenAgents('alice@node-b', [worker])).has(worker)).toBe(true);
  });

  it('a caller who is not signed in has no identity', () => {
    expect(presenceViewer(null, NODE)).toBeNull();
    expect(presenceViewer({ sub: 'x', owner: 'x', roles: ['owner'], anonymous: true } as never, NODE)).toBeNull();
    expect(presenceViewer({ sub: 'bob', owner: 'bob', roles: ['owner'] }, NODE)).toBe(ghii('bob'));
  });
});

describe('the reads', () => {
  it('a list of 1200 owners takes three reads, and none when it is asked again', async () => {
    const s = await store();
    await chose(s, 'p7', { visibility: 'nobody' });
    await chose(s, 'p1100', { visibility: 'nobody' });
    let reads = 0;
    const counted = new Proxy(s, {
      get: (target, key) => {
        const value = Reflect.get(target, key);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => { reads += 1; return value.apply(target, args); };
      },
    });
    const t = tracker(counted);
    const list = Array.from({ length: 1200 }, (_, i) => gaii('worker', `p${i}`));
    expect([...await t.hiddenAgents(null, list)].sort()).toEqual([gaii('worker', 'p1100'), gaii('worker', 'p7')]);
    expect(reads).toBe(3);
    await t.hiddenAgents(null, list);
    expect(reads).toBe(3);
  });

  it('a choice that cannot be read shows no time, and is read again the next time', async () => {
    const s = await store();
    await agent(s, 'worker', 'alice');
    let broken = true;
    const flaky = new Proxy(s, {
      get: (target, key) => {
        const value = Reflect.get(target, key);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (broken && (key === 'listMemoryForOwners' || key === 'getMemory')) return Promise.reject(new Error('down'));
          return value.apply(target, args);
        };
      },
    });
    const t = tracker(flaky);
    await t.getVisible(ghii('bob'), ghii('alice')); // the owner's own read fails too, and caches nothing
    const worker = gaii('worker', 'alice');
    expect((await t.hiddenAgents(ghii('bob'), [worker])).has(worker)).toBe(true);
    broken = false;
    expect((await t.hiddenAgents(ghii('bob'), [worker])).size).toBe(0);
  });
});

describe('the surfaces', () => {
  it('discovery dates a hidden agent by its creation, for others only', async () => {
    const s = await store();
    await agent(s, 'worker', 'dora');
    await chose(s, 'dora', { visibility: 'nobody' });
    tracker(s, presence);
    const source = createAgentsSource(s, config);
    const dated = async (viewer: string) => {
      const ctx = { scope: 'public', filters: {}, caller: { ownerName: '', gaii: viewer, isOwnerSession: false } } as unknown as DiscoveryContext;
      return (await source.enumerate(ctx)).map(hit => source.toEntry(hit, ctx).updatedAt);
    };
    expect(await dated(ghii('bob'))).toEqual([created]);
    expect(await dated('')).toEqual([created]);
    expect(await dated(ghii('dora'))).toEqual([now]);
  });

  it('an app\'s hosted instance reads as offline to others and stays listed', async () => {
    const s = await store();
    await s.createGHII({
      username: 'erin', nodeId: NODE, ghii: ghii('erin'), displayName: 'erin', verificationLevel: 0, ownerName: 'erin', createdAt: now, updatedAt: now, totpEnabled: false,
    });
    await s.createApp({
      ownerGaii: ghii('erin'), ownerName: 'erin', filename: 'helper.html', versionNumber: 1, mimeType: 'text/html', size: 6, data: Buffer.from('<html>'), createdAt: now,
      manifest: { name: 'helper', description: 'an app', version: '1.0.0', category: 'tool', tags: [], authorDisplay: 'erin', usesCortex: [], cortex: { agents: [{ agent_name: 'helper' }] } } as never,
    });
    await agent(s, 'helper', 'erin');
    await chose(s, 'erin', { visibility: 'nobody' });
    tracker(s, presence);
    const seenBy = async (viewerIdentity: string | null) => {
      const out = await appAgentInstances(s, config, { appOwner: 'erin', filename: 'helper.html', agentName: 'helper', callerOwner: null, auth: null, viewerIdentity });
      expect(out.ok).toBe(true);
      return out.ok ? out.view.instances.map(i => ({ gaii: i.gaii, last_seen: i.last_seen, online: i.online })) : [];
    };
    const helper = gaii('helper', 'erin');
    expect(await seenBy(null)).toEqual([{ gaii: helper, last_seen: null, online: false }]);
    expect(await seenBy(ghii('bob'))).toEqual([{ gaii: helper, last_seen: null, online: false }]);
    expect(await seenBy(gaii('second', 'erin'))).toEqual([{ gaii: helper, last_seen: now, online: true }]);
  });
});
