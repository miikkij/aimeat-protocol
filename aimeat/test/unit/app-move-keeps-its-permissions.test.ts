/**
 * @file test/unit/app-move-keeps-its-permissions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An organism's app that moves to another member keeps the grants people gave it
 *   (services/app/transfer/steps.ts, keepGrants), and its name changes from `alice/helper.html` to
 *   `bob/helper.html`. The records beside those grants that name the app follow it: what an owner lets
 *   it do on a remote MCP server, the publish requests it filed, the shared channel it posts through and
 *   the notification choice made for it. An app that moves without its grants takes none of them.
 * @structure the publish requests · the MCP grants · the channel and the notification choice ·
 *   a move without the grants · the same step run twice
 * @usage npx vitest run test/unit/app-move-keeps-its-permissions.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 76).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { McpServerRecord } from '../../src/models/mcp-server-schemas.js';
import { listMcpGrants, NS_MCP_GRANT, putMcpGrant, resolveMcpAccess, type McpGrant } from '../../src/services/mcp-client/grants.js';
import { callAuthority } from '../../src/auth/effective-scopes.js';
import { callerPrincipal } from '../../src/utils/gaii.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { listPublishRequestsFor } from '../../src/services/publish-requests/decide.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { bindDelegationApp, noteDeclined, readDelegationApp } from '../../src/services/connections/delegation-binding.js';
import { readNotificationSettings, updateNotificationSettings } from '../../src/services/notifications/settings.js';
import { moveApp } from '../../src/services/app/transfer/service.js';
import { renameAppInItsPermissions } from '../../src/services/app/transfer/kept-permissions.js';

const NODE = 'unit-node';
const at = new Date().toISOString();
const FILE = 'helper.html';
const OLD = `alice/${FILE}`;
const NEW = `bob/${FILE}`;
let storage: Storage;
let config: AimeatConfig;
const ghii = (n: string) => `${n}@${NODE}`;

async function publish(filename: string): Promise<void> {
  await storage.createApp({
    ownerGaii: ghii('alice'), ownerName: 'alice', filename, versionNumber: 1, manifest: { name: 'Helper', description: 'Helps.' } as never,
    mimeType: 'text/html', size: 4, data: Buffer.from('help'), createdAt: at,
  });
}

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://unit.test', publishGate: 'agents-and-apps' } as AimeatConfig;
  for (const name of ['alice', 'bob', 'carol']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({ ghii: ghii(name), nodeId: NODE, ownerName: name, username: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  }
  await publish(FILE);
  for (const who of ['alice', 'carol']) {
    await storage.createAppGrant({
      grantId: `g-${who}`, app: OLD, appName: 'Helper', appOrigin: 'https://x.unit.test', owner: who, gaii: ghii(who),
      scopes: ['memory:write', 'mcp:use'], refreshTokenHash: null, createdAt: at, lastUsedAt: null, revoked: false,
    } as never);
  }
});

/** The token POST /v1/apps/token mints for the grant as it is now (routes/app-grants.ts). */
async function tokenOf(who: string) {
  const g = (await storage.getAppGrant(`g-${who}`))!;
  return { sub: g.gaii, owner: g.owner, roles: ['app'], scopes: g.scopes, app: g.app };
}

async function moveToBob(keepGrants = true) {
  const id = (await storage.getAppIdentityByApp(ghii('alice'), FILE))!;
  const out = await moveApp({ storage, config }, id, { ownerGhii: ghii('bob'), ownerName: 'bob' },
    { domains: 'move', opening: 'keep', formerOwner: 'none' } as never, ghii('alice'), keepGrants ? { keepGrants: true } : {});
  expect(out.failed).toEqual([]);
}

/** What POST /v1/memory does for the app in Carol's name: a change of a public record waits for her. */
async function change(text: string) {
  const t = await tokenOf('carol');
  const out = await writeMemoryRecord({ storage, config }, { principal: t.sub, targetGaii: t.sub, scopes: t.scopes, roles: t.roles, app: t.app },
    { key: 'site.text', value: { text }, visibility: 'public', gatePublic: true, pipeline: 'test' } as never);
  expect('held' in out && out.held).toBe(true);
}

describe('the publish requests of an app that moved with its grants', () => {
  const seen = async () => {
    const t = await tokenOf('carol');
    const r = await listPublishRequestsFor({ storage, config }, { caller: callerFromAuth(t, NODE, storage), app: t.app });
    return r.ok ? r.requests.length : -1;
  };
  beforeEach(async () => {
    await storage.setMemory({ key: 'site.text', ownerGaii: ghii('carol'), value: { text: 'first' }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    await change('second');
  });

  it('are still read by the app that filed them', async () => {
    expect(await seen()).toBe(1);
    await moveToBob();
    expect(await seen()).toBe(1);
  });

  it('are joined by its next change, so one request waits for the record and not two', async () => {
    await moveToBob();
    await change('third');
    const waiting = (await listPublishRequests(storage, ghii('carol'))).filter(r => r.state === 'awaiting_owner');
    expect(waiting.map(r => [r.requested_by.app, r.updates?.map(u => u.key)])).toEqual([[NEW, ['site.text']]]);
  });
});

const server = { id: randomUUID(), slug: 'jira', title: 'Jira', ownership: 'owner', ownerGhii: ghii('alice'), organismId: null, enabled: true, status: 'active' } as unknown as McpServerRecord;
const give = (grantee: string, tools: string[] | '*', writer = 'alice') => putMcpGrant(storage, {
  type: 'aimeat:McpGrant', ownerGhii: ghii(writer), server: server.slug, serverId: server.id, grantee, tools, expires: null, grantedBy: ghii(writer), grantedAt: at,
} as McpGrant);
const grants = async (who = 'alice') => (await listMcpGrants(storage, ghii(who))).map(g => [g.grantee, g.tools]).sort();

describe('the grants on a remote MCP server for an app that moved with its grants', () => {
  /** As POST /v1/mcp-servers/:id/call asks: the caller's principal and callAuthority of the token. */
  const may = async (tool: string) => {
    const t = await tokenOf('alice');
    return (await resolveMcpAccess({ storage, server, grantee: callerPrincipal(t, NODE), tool, ...callAuthority(t) })).allowed;
  };

  it('still hold the app to the tools the owner chose, beside an open `*` grant', async () => {
    await give(`app:${OLD}`, ['read_issue']);
    await give('*', '*');
    expect([await may('read_issue'), await may('delete_issue')]).toEqual([true, false]);
    await moveToBob();
    expect([await may('read_issue'), await may('delete_issue')]).toEqual([true, false]);
  });

  it('still give the app the tool the owner chose for it, beside a narrow `*` grant', async () => {
    await give(`app:${OLD}`, ['create_issue']);
    await give('*', ['read_issue']);
    await moveToBob();
    expect(await may('create_issue')).toBe(true);
  });

  it('follow it in every account, and an app of the same file name by somebody else keeps its own', async () => {
    await give(`app:${OLD}`, ['read_issue'], 'carol');
    await give(`app:carol/${FILE}`, ['create_issue'], 'carol');
    await moveToBob();
    expect(await grants('carol')).toEqual([[`app:${NEW}`, ['read_issue']], [`app:carol/${FILE}`, ['create_issue']]]);
  });

  it('a grant that names two of the former owner\'s apps decides for both after the move', async () => {
    // The loose comparison of a grant's file reads `helper-html` and `helper.html` as one name.
    await publish('helper-html');
    await give('app:alice/helper-html', ['read_issue']);
    await give('*', '*');
    expect(await may('delete_issue')).toBe(false);
    await moveToBob();
    expect(await grants()).toEqual([['*', '*'], ['app:alice/helper-html', ['read_issue']], [`app:${NEW}`, ['read_issue']]].sort());
    expect(await may('delete_issue')).toBe(false);
  });
});

describe('the other records that name the app', () => {
  const seed = async () => {
    await bindDelegationApp(storage, NODE, 'd-1', OLD, 'owner-allowed');
    await noteDeclined(storage, NODE, 'd-2', OLD);
    await updateNotificationSettings(storage, ghii('carol'), cur => ({ ...cur, senders: { ...cur.senders, [`app:${OLD}`]: { push: false, muted: true } } }));
  };
  const now = async () => [
    (await readDelegationApp(storage, NODE, 'd-1')).app,
    (await readDelegationApp(storage, NODE, 'd-2')).declined,
    Object.keys((await readNotificationSettings(storage, ghii('carol'))).senders),
  ];

  it('the channel it may post through, the one it may not, and a person\'s mute follow it', async () => {
    await seed();
    await moveToBob();
    expect(await now()).toEqual([NEW, [NEW], [`app:${NEW}`]]);
  });

  it('a move without the grants takes none of them, nor the grants on an MCP server', async () => {
    await seed();
    await give(`app:${OLD}`, ['create_issue']);
    await moveToBob(false);
    expect(await now()).toEqual([OLD, [OLD], [`app:${OLD}`]]);
    expect(await grants()).toEqual([[`app:${OLD}`, ['create_issue']]]);
  });

  it('the step run again, also after it stopped halfway, ends the same', async () => {
    await seed();
    await give(`app:${OLD}`, ['create_issue']);
    const move = { nodeId: NODE, fromRef: OLD, toRef: NEW, remaining: [] };
    const keysNow = async () => (await storage.listMemory(NS_MCP_GRANT)).map(r => r.key);
    await renameAppInItsPermissions(storage, move);
    const [first, keys] = [await now(), await keysNow()];
    // Halfway: the new grant is written and the old one is still there.
    await give(`app:${OLD}`, ['create_issue']);
    await renameAppInItsPermissions(storage, move);
    expect([await now(), await keysNow()]).toEqual([first, keys]);
    expect(await grants()).toEqual([[`app:${NEW}`, ['create_issue']]]);
  });
});
