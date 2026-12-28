/**
 * @file test/unit/extension-caller-keep-action.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only step services/scope-keep/caller-scope-keep.ts gives a caller only what the
 *   action it used asks for (Jouni, 2026-12-28): the usage row names the action, a comment in its script
 *   asks for nothing, and a word the account history says the caller had, and it lacks now, stays off.
 *   A call whose row names no action is still read as the whole extension.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-caller-keep-action.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { keepExtensionCallersOnce } from '../../src/services/scope-keep/caller-scope-keep.js';
import { migrateRestScopeKeepWorkingOnce } from '../../src/services/app/rest-scope-keep-working-migration.js';
import { recordScopeAddition } from '../../src/services/agent/scope-add.js';
import { readAppScopeAllowance } from '../../src/services/app-record/scope-allowance-store.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'keep-action-node';
const LONG_AGO = '2020-01-05T08:00:00.000Z';
const MADE = '2026-12-10T08:00:00.000Z';
const run = (body: string) => `export default async function(ctx, input){ ${body} }`;
/** One extension with an action of each kind. */
const ACTIONS: Record<string, string> = {
  look: run('const f = await ctx.files.read(input.ref); return { found: !!f };'),
  release: run('return ctx.datapackage.publish({ name: input.name, resources: [] });'),
  count: run('return { n: 1 };'),
  noted: run('/* once ctx.files.read(ref) */\n // ctx.datapackage.publish({})\n return { n: 1 };'),
  linked: run("const at = 'https://node.test/a'; return { at, f: await ctx.files.read(input.ref) };"),
};

let storage: Storage & { close(): void };
let config: AimeatConfig;

const gaii = (name: string) => `${name}#bob@${NODE}`;
const geai = (name: string) => `eco:${name}#bob@${NODE}`;
async function extension(name: string, owner: string, scripts: Record<string, string>): Promise<void> {
  await storage.createExtension({
    name, version: '1.0.0', description: 'd', author: owner, status: 'active', active: true, requiredApis: [], federation: {}, config: {}, limits: {},
    actions: Object.entries(scripts).map(([id, scriptContent]) => ({ id, method: 'POST', path: `/${id}`, inputSchema: {}, outputSchema: {}, scriptContent })),
    installedBy: owner, installedByPrincipal: owner, installedAt: LONG_AGO,
  } as never);
}
async function agent(name: string, createdAt = MADE, scopes = ['ext:invoke']): Promise<void> {
  await storage.createAgent({
    name, owner: 'bob', gaii: gaii(name), publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
    defaultScopes: scopes, createdAt, lastSeen: createdAt,
  } as never);
}
async function ecosystemApp(app: string): Promise<void> {
  await storage.createEcosystemApp({
    app, owner: 'bob', geai: geai(app), publicKey: 'pk', scopes: ['ext:invoke'], status: 'active', morselBalance: 0, createdAt: MADE, updatedAt: MADE, lastSeen: MADE,
  } as never);
}
const row = (over: Record<string, unknown>) => storage.appendUsageCall([{
  id: `row-${Math.random()}`, ts: '2026-12-11T08:00:00.000Z', ownerGhii: `bob@${NODE}`, actorGaii: `bob@${NODE}`, actorKind: 'agent', surface: 'http',
  coordinate: 'POST /v1/memory', appId: '', counterpartyGhii: '', outcome: 'ok', reason: '', durationMs: 0, answerChars: 0, chargedUnits: 0,
  unit: '', currency: '', entitlementId: '', runId: '', meta: {}, ...over,
} as never]);
const calledOverRest = (actorGaii: string, target: string) => row({ actorGaii, coordinate: 'POST /v1/ext/:extName/:actionId', meta: { target } });
const calledElsewhere = (actorGaii: string, coordinate: string) => row({ actorGaii, surface: 'extension', coordinate });
const scopesOf = async (name: string) => (await storage.getAgent(gaii(name)))!.defaultScopes!.slice().sort();
const appScopes = async (name: string) => (await storage.getEcosystemApp(geai(name)))!.scopes.slice().sort();

const READS = ['ext:invoke', 'storage:read'];
const PUBLISHES = ['ext:invoke', 'memory:write', 'storage:write'];
const BOTH = ['ext:invoke', 'memory:write', 'storage:read', 'storage:write'];

beforeEach(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as never;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
  for (const name of ['alice', 'bob', 'carol']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: LONG_AGO } as never);
  // The node recorded REST calls before the agents of these tests were made.
  await row({ ts: '2026-12-02T08:00:00.000Z' });
  await extension('tools', 'alice', ACTIONS);
});
afterEach(() => storage.close());

describe('the words follow the action that was called', () => {
  it('an agent gets what its action asks, and nothing for an action that asks nothing', async () => {
    const used = { reader: ['look'], publisher: ['release'], counter: ['count'], commented: ['noted'], address: ['linked'], several: ['count', 'look', 'release'] };
    for (const [name, actions] of Object.entries(used)) {
      await agent(name);
      for (const a of actions) await calledElsewhere(gaii(name), `tools/${a}`);
    }
    await keepExtensionCallersOnce(storage, config);
    expect.soft(await scopesOf('reader')).toEqual(READS);
    expect.soft(await scopesOf('publisher')).toEqual(PUBLISHES);
    expect.soft(await scopesOf('counter')).toEqual(['ext:invoke']);
    expect.soft(await scopesOf('commented')).toEqual(['ext:invoke']);
    expect.soft(await scopesOf('address'), 'an address in a string hides no call').toEqual(READS);
    expect.soft(await scopesOf('several')).toEqual(BOTH);
  });

  it('a REST row names the action too, also with the owner or a copy in the address', async () => {
    const targets = { plain: 'tools/look', full: 'alice/tools/release', copy: 'tools/main/release' };
    for (const [name, target] of Object.entries(targets)) { await ecosystemApp(name); await calledOverRest(geai(name), target); }
    await keepExtensionCallersOnce(storage, config);
    expect.soft(await appScopes('plain')).toEqual(READS);
    expect.soft(await appScopes('full')).toEqual(PUBLISHES);
    expect.soft(await appScopes('copy')).toEqual(PUBLISHES);
  });

  it('a hosted app gets the words of every action it is recorded with, whoever used it', async () => {
    for (const file of ['board.html', 'list.html']) {
      const data = Buffer.from('<html><head><meta name="aimeat-scopes" content="ext:invoke"></head><body><script>AIMEAT.data.action(settings.ext, settings.action, {});</script></body></html>');
      await storage.createApp({
        ownerGaii: `carol@${NODE}`, ownerName: 'carol', filename: file, versionNumber: 1,
        manifest: { name: file, description: 'd', version: '1.0.0', author: 'carol', category: 'tool', tags: [] } as never,
        mimeType: 'text/html', size: data.length, data, createdAt: MADE,
      });
      for (const person of ['alice', 'bob']) {
        await storage.createAppGrant({
          grantId: `g-${file}-${person}`, app: `carol/${file}`, appName: file, appOrigin: 'https://carol.node.test', owner: person, gaii: `${person}@${NODE}`,
          scopes: ['ext:invoke'], refreshTokenHash: null, createdAt: MADE, lastUsedAt: null, revoked: false,
        } as never);
      }
    }
    const byApp = (slug: string, person: string, action: string) => row({
      ownerGhii: `${person}@${NODE}`, actorGaii: `eco:${slug}#${person}@${NODE}`, actorKind: 'app', surface: 'extension', coordinate: `tools/${action}`,
    });
    await byApp('board-html', 'alice', 'look');
    await byApp('board-html', 'bob', 'release');
    await byApp('list-html', 'alice', 'look');
    await keepExtensionCallersOnce(storage, config);
    expect((await readAppScopeAllowance(storage, 'carol/board.html'))?.words.slice().sort()).toEqual(['memory:write', 'storage:read', 'storage:write']);
    expect((await readAppScopeAllowance(storage, 'carol/list.html'))?.words).toEqual(['storage:read']);
  });

  it('a call that names no action is read as the whole extension, without its comments', async () => {
    await extension('bob/shelf', 'bob', { release: ACTIONS.release!, count: ACTIONS.count! });
    await agent('chat');
    await row({ actorGaii: gaii('chat'), surface: 'mcp', coordinate: 'aimeat_extension_invoke' });
    // An action the extension no longer has says nothing about what the call used.
    await agent('renamed');
    await calledElsewhere(gaii('renamed'), 'tools/fetch-one');
    await keepExtensionCallersOnce(storage, config);
    expect(await scopesOf('chat')).toEqual(PUBLISHES);
    expect(await scopesOf('renamed')).toEqual(BOTH);
  });

  it('a call that names no action asks nothing of an extension that only mentions the calls in comments', async () => {
    await extension('bob/quiet', 'bob', { noted: ACTIONS.noted! });
    await agent('chat');
    await row({ actorGaii: gaii('chat'), surface: 'mcp', coordinate: 'aimeat_extension_invoke' });
    await keepExtensionCallersOnce(storage, config);
    expect(await scopesOf('chat')).toEqual(['ext:invoke']);
  });
});

describe('a word the owner took away', () => {
  it('stays off an agent that the owner\'s other agent had given it to', async () => {
    for (const name of ['narrowed', 'other']) { await agent(name); await calledElsewhere(gaii(name), 'tools/release'); }
    await recordScopeAddition({ storage, config }, gaii('helper'), (await storage.getAgent(gaii('narrowed')))!, ['memory:write', 'task:read']);
    await keepExtensionCallersOnce(storage, config);
    expect(await scopesOf('narrowed')).toEqual(['ext:invoke', 'storage:write']);
    expect(await scopesOf('other'), 'an agent the line does not name').toEqual(PUBLISHES);
  });

  it('stays off a principal that an earlier start had given it to, one of several on one line', async () => {
    for (const name of ['narrowed', 'other']) { await agent(name, MADE, ['ext:invoke', 'memory:read']); await calledElsewhere(gaii(name), 'tools/look'); }
    await ecosystemApp('radio');
    await calledOverRest(geai('radio'), 'tools/look');
    const earlier = await migrateRestScopeKeepWorkingOnce(storage, config);
    expect(earlier.agents.find(a => a.name === 'narrowed')?.words).toContain('storage:read');
    const held = (await storage.getAgent(gaii('narrowed')))!.defaultScopes!;
    expect(await storage.setAgentScopesIf(gaii('narrowed'), held, ['ext:invoke'])).toBe(true);
    const eco = (await storage.getEcosystemApp(geai('radio')))!.scopes;
    expect(await storage.setEcosystemAppScopesIf(geai('radio'), eco, ['ext:invoke'])).toBe(true);
    await keepExtensionCallersOnce(storage, config);
    expect(await scopesOf('narrowed')).toEqual(['ext:invoke']);
    expect(await scopesOf('other')).toContain('storage:read');
    expect(await appScopes('radio')).toEqual(['ext:invoke']);
  });

  it('is no answer for a new agent of the same name', async () => {
    await agent('again', LONG_AGO);
    await recordScopeAddition({ storage, config }, gaii('helper'), (await storage.getAgent(gaii('again')))!, ['storage:read']);
    await storage.deleteAgent(gaii('again'));
    const later = new Date(Date.now() + 1).toISOString();
    await agent('again', later);
    await calledElsewhere(gaii('again'), 'tools/look');
    await new Promise(r => setTimeout(r, 20));
    await keepExtensionCallersOnce(storage, config);
    expect(await scopesOf('again')).toEqual(READS);
  });
});
