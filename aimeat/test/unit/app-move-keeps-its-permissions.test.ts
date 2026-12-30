/**
 * @file test/unit/app-move-keeps-its-permissions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An organism's app that moves to another member keeps the grants people gave it
 *   (services/app/transfer/internal/steps.ts, keepGrants), and its name changes from `alice/helper.html` to
 *   `bob/helper.html`. The records beside those grants that name the app follow it: what an owner lets
 *   it do on a remote MCP server, the publish requests it filed, the shared channel it posts through and
 *   the notification choice made for it, and the file writes it kept. An app that moves without its grants
 *   takes none of them. A hold is no permission: the app stays held from a library's new holder after every
 *   move, until its new owner allows it.
 * @structure the publish requests · the MCP grants · the file writes · the channel named in full · the held
 *   library · the channel and the notification choice · a move without the grants · the same step run twice
 * @usage npx vitest run test/unit/app-move-keeps-its-permissions.test.ts
 * @version-history
 *   v1.3.0 — 2026-12-30 — A question does not cover another app that comes under the same file name.
 *   v1.2.0 — 2026-12-27 — The answers about a company's page and public facts.
 *   v1.1.0 — 2026-12-26 — File writes, a channel permission that names the app in full, a held library.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 76).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { McpServerRecord } from '../../src/models/mcp-server-schemas.js';
import { listMcpGrants, NS_MCP_GRANT, putMcpGrant, resolveMcpAccess, type McpGrant } from '../../src/services/mcp-client/grants.js';
import { callAuthority } from '../../src/auth/effective-scopes.js';
import { callerPrincipal } from '../../src/utils/gaii.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { companyFactsWriteRefusal } from '../../src/services/company/company-facts-key.js';
import { companyPageWriteRefusal } from '../../src/services/company/company-page-key.js';
import { publicFactsKey } from '../../src/services/company-public/facts.js';
import { decidePublishRequest, listPublishRequestsFor } from '../../src/services/publish-decisions/decide.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import type { ConnectionRecord } from '../../src/models/connection-schemas.js';
import { bindDelegationApp, delegationView, noteDeclined, readDelegationApp } from '../../src/services/connections/delegation-binding.js';
import { delegationCallerDecision, publisherRefusal } from '../../src/services/connections/delegation-caller.js';
import { appFilesWriteAsk, keepExtensionFilesWriteOnce } from '../../src/services/extension/files-write-keep.js';
import { heldForRequest, HOLDER_CHANGE_KEY, moveAppInHolderChanges, type CortexHolderChange } from '../../src/services/cortex/holder-change.js';
import { applyCortexHolder } from '../../src/services/publish-decisions/internal/apply-cortex-holder.js';
import { readNotificationSettings, updateNotificationSettings } from '../../src/services/notifications/settings.js';
import { moveApp } from '../../src/services/app/transfer/service.js';
import { renameAppInItsPermissions } from '../../src/services/app-rename/kept-permissions.js';

const NODE = 'unit-node';
const at = new Date().toISOString();
const FILE = 'helper.html';
const OLD = `alice/${FILE}`;
const NEW = `bob/${FILE}`;
let storage: Storage;
let config: AimeatConfig;
const ghii = (n: string) => `${n}@${NODE}`;

async function publish(filename: string, createdAt = at): Promise<void> {
  await storage.createApp({
    ownerGaii: ghii('alice'), ownerName: 'alice', filename, versionNumber: 1, manifest: { name: 'Helper', description: 'Helps.' } as never,
    mimeType: 'text/html', size: 4, data: Buffer.from('help'), createdAt,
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

describe('the answer about a company of an app that moved with its grants', () => {
  it('still lets the app write the page and the public facts, unasked, and an app at the old name is asked about', async () => {
    const company = await createCompany(storage, ghii('carol'), { name: 'Carol Oy', slug: 'carol-oy' } as never);
    const principal = `eco:helper-html#${ghii('carol')}`;
    const refused = async (ref: string) => [
      await companyPageWriteRefusal({ storage, config }, ghii('carol'), company.id, { requester: { principal, kind: 'app', sub: ghii('carol'), app: ref }, inPerson: false, writesCompany: false }),
      await companyFactsWriteRefusal({ storage, config }, ghii('carol'), publicFactsKey('carol-oy'), { principal: ghii('carol'), roles: ['app'], scopes: ['memory:write'], app: ref }),
    ].map(r => r !== null);
    expect(await refused(OLD)).toEqual([true, true]);
    for (const r of await listPublishRequests(storage, ghii('carol'))) {
      const out = await decidePublishRequest({ storage, config }, { caller: callerFromAuth({ sub: 'carol', owner: 'carol', roles: ['owner'], scopes: [] } as never, NODE, storage) }, r.id, 'approve');
      expect(out.ok, JSON.stringify(out)).toBe(true);
    }
    expect(await refused(OLD)).toEqual([false, false]);
    await moveToBob();
    expect(await refused(NEW)).toEqual([false, false]);
    expect(await refused(OLD)).toEqual([true, true]);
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

/** An app grant of `owner` for `app`, made after the move. */
const newGrant = (grantId: string, app: string, owner = 'carol') => storage.createAppGrant({
  grantId, app, appName: 'Helper', appOrigin: 'https://x.unit.test', owner, gaii: ghii(owner),
  scopes: ['ext:invoke'], refreshTokenHash: null, createdAt: at, lastUsedAt: null, revoked: false,
} as never);
const later = () => new Date(Date.now() + 60_000).toISOString();

describe('the file writes of an app published before storage:write was asked', () => {
  /** What an extension's ctx.files.write answers the app under this grant; undefined lets it write. */
  const ask = (appGrantId = 'g-carol') => appFilesWriteAsk(storage, NODE, { kind: 'app', gaii: ghii('carol'), owner: 'carol', scopes: ['ext:invoke'], appGrantId });
  beforeEach(async () => {
    await keepExtensionFilesWriteOnce(storage, config, { existedBefore: new Date(Date.now() + 1000).toISOString() });
    expect(await ask()).toBeUndefined();
  });

  it('go on after a move with the grants; a later app of its old name is asked', async () => {
    await moveToBob();
    expect(await ask()).toBeUndefined();
    await publish(FILE, later());
    await newGrant('g-later', OLD);
    expect(await ask('g-later')).toContain('storage:write');
  });

  it('are asked for the permission after a move without the grants', async () => {
    await moveToBob(false);
    await newGrant('g-new', NEW);
    expect(await ask('g-new')).toContain('storage:write');
  });
});

describe('a shared channel whose permission names the app in full', () => {
  const LABEL = `app:${OLD}`;
  const connection = {
    id: 'c-1', principal: ghii('alice'), mode: 'shared', provider: 'x', instance: null, accountLabel: '@alice-shop', externalId: 'x-1',
    credential: 'none', credentialShape: 'oauth2', scopes: [], expiresAt: null, status: 'active', lastOkAt: null, lastError: null,
    createdAt: at, updatedAt: at, providerClientId: null,
  } as unknown as ConnectionRecord;
  const permission = async () => (await storage.getDelegation('d-full'))!;
  /** The app's page still sends the label it was made with. */
  const decide = async (app: string) => (await delegationCallerDecision({ storage, config }, { ...await tokenOf('carol'), app } as never, LABEL, 'publish-video')).kind;
  beforeEach(async () => {
    await storage.createConnection(connection);
    await storage.upsertDelegation({
      id: 'd-full', connectionId: 'c-1', appId: LABEL, action: 'publish-video', fixed: {}, perUserLimit: null, moderation: 'auto', enabled: true, createdAt: at, updatedAt: at,
    });
    expect(await decide(OLD)).toBe('pass');
  });

  it('is open to the app after a move with the grants, and not to a later app of its old name', async () => {
    await moveToBob();
    expect(await decide(NEW)).toBe('pass');
    expect(await publisherRefusal({ storage, config }, ghii('carol'), await permission(), connection)).toBeNull();
    expect((await delegationView(storage, NODE, await permission())).bound_app).toBe(NEW);
    expect(await decide(OLD)).toBe('refuse');
  });

  it('stays with the name it was given to after a move without the grants', async () => {
    await moveToBob(false);
    expect(await decide(NEW)).toBe('refuse');
    expect((await delegationView(storage, NODE, await permission())).bound_app).toBe(OLD);
  });

  it('stays with the app that moved when a later app of the old name moves too', async () => {
    await moveToBob();
    await renameAppInItsPermissions(storage, { nodeId: NODE, fromRef: OLD, toRef: `carol/${FILE}`, remaining: [] });
    expect([await decide(NEW), await decide(`carol/${FILE}`)]).toEqual(['pass', 'refuse']);
  });
});

describe('an app held from the new holder of a library it loads', () => {
  const OTHER = 'alice/other.html';
  const held = (app: string) => heldForRequest({ storage, config }, 'drums', { referer: `https://unit.test/v1/apps/${app}` });
  const owners = async () => ((await storage.getMemory(`system@${NODE}`, HOLDER_CHANGE_KEY('drums')))!.value as unknown as CortexHolderChange).owners;
  /** The question the load of a held app files for `who` (without delaying the answer). */
  const question = (who: string) => vi.waitFor(async () => {
    const r = (await listPublishRequests(storage, ghii(who))).find(q => q.kind === 'cortex-holder' && q.state === 'awaiting_owner');
    expect(r).toBeDefined();
    return r!;
  });
  /** `dave` holds the name now, and these owners' apps loaded it before. */
  const seed = async (asks: CortexHolderChange['owners'], holder = 'dave') => {
    await storage.createCortexExtension({
      name: 'drums', namespace: holder, shortName: 'drums', apiVersion: 'v1', version: '1.0.0', description: 'd', author: holder,
      tags: [], labels: {}, status: 'active', visibility: 'public', installedAt: at, installedBy: holder, manifest: '',
      components: [], activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] },
    } as never);
    await storage.setMemory({
      key: HOLDER_CHANGE_KEY('drums'), ownerGaii: `system@${NODE}`, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
      value: { name: 'drums', holder, freedAt: at, since: at, asker: ghii(holder), owners: asks },
    });
  };
  const waiting = (...apps: string[]) => ({ apps, request_id: null, allowed: false });

  it.each([true, false])('is held under its new name too, and its new owner is asked (grants kept: %s)', async keepGrants => {
    await seed({ alice: waiting(OLD, OTHER) });
    await moveToBob(keepGrants);
    expect([await held(NEW), await held(OTHER)]).toEqual([true, true]);
    const asked = await question('bob');
    expect(asked.target.apps).toBe(NEW);
    expect(await applyCortexHolder({ storage, config }, ghii('bob'), asked)).toEqual({ ok: true });
    expect([await held(NEW), await held(OTHER)]).toEqual([false, true]);
    expect((await owners()).alice.apps).toEqual([OTHER]);
  });

  it('a new owner whose question waits is asked again about all of their apps', async () => {
    const MINE = 'bob/mine.html';
    await seed({ alice: waiting(OLD), bob: waiting(MINE) });
    await held(MINE);
    const first = await question('bob');
    await moveToBob();
    expect(Object.keys(await owners())).toEqual(['bob']);
    expect(await applyCortexHolder({ storage, config }, ghii('bob'), first)).toMatchObject({ ok: false });
    await held(NEW);
    await vi.waitFor(async () => expect((await listPublishRequests(storage, ghii('bob'))).map(r => r.target.apps)).toContain(`${MINE},${NEW}`));
  });

  it.each(['waits', 'was declined', 'waits, and the app was loaded'])('a question that %s does not cover another app that comes under the same file name', async state => {
    await seed({ alice: waiting(OLD), carol: waiting(`carol/${FILE}`) });
    await held(OLD);
    const first = await question('alice');
    await vi.waitFor(async () => expect((await owners()).alice.request_id).toBe(first.id));
    const answer = (id: string, word: 'approve' | 'decline') => decidePublishRequest({ storage, config },
      { caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never, NODE, storage) }, id, word);
    if (state === 'was declined') expect(await answer(first.id, 'decline')).toMatchObject({ ok: true });
    // Alice's helper.html goes to bob, and carol's own helper.html comes to alice.
    await moveAppInHolderChanges(storage, config, OLD, NEW);
    await moveAppInHolderChanges(storage, config, `carol/${FILE}`, OLD);
    if (state.endsWith('loaded')) {
      await held(OLD);
      await vi.waitFor(async () => expect((await owners()).alice.request_id).toBeTruthy());
    }
    expect(await answer(first.id, 'approve')).toMatchObject({ ok: false, status: 409 });
    expect(await held(OLD)).toBe(true);
    // KEPT: the question about the app that came is asked, and its approval holds.
    const next = await question('alice');
    expect(next.id).not.toBe(first.id);
    expect(await answer(next.id, 'approve')).toMatchObject({ ok: true });
    expect(await held(OLD)).toBe(false);
  });

  it('USE KEPT: an app whose owner had allowed the library loads it after the move', async () => {
    await seed({ alice: { ...waiting(OLD), allowed: true } });
    await moveToBob();
    expect(await held(NEW)).toBe(false);
  });

  it('USE KEPT: the new owner\'s own answer for this holder holds for the app too', async () => {
    await seed({ alice: waiting(OLD), bob: { ...waiting('bob/mine.html'), allowed: true } });
    await moveToBob();
    expect([await held(NEW), await held('bob/mine.html')]).toEqual([false, false]);
  });

  it('is not held when its new owner holds the library', async () => {
    await seed({ alice: waiting(OLD) }, 'bob');
    await moveToBob();
    expect(await held(NEW)).toBe(false);
    expect(await owners()).toEqual({});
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
