/**
 * @file test/unit/extension-caller-keep.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only step that keeps the callers of an extension working when its scripts begin to
 *   ask the calling credential for storage:read (ctx.files.read, ctx.datapackage.open / rows) and for
 *   storage:write and memory:write (ctx.datapackage.publish / fail); services/scope-keep/caller-scope-keep.ts.
 *
 *   APPS: one that names such an extension in a REST path, in AIMEAT.data.action, in a constant or in a
 *   cortex library it loads gets the words that extension asks for; one recorded as having called it gets
 *   them too; one that only mentions the name, calls another extension, asks for the words itself, or is
 *   published later gets nothing, and neither does a removed word or a grant its holder narrowed.
 *   PRINCIPALS: an agent, an ecosystem app and an access token get the words of what they are recorded as
 *   having called; one that never called, was refused, may not call, or was made later gets nothing.
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-caller-keep.test.ts
 * @version-history
 *   2026-12-28 — The ecosystem app that called only an action that reads gets only the read word, and one that
 *     called the publishing action keeps the write words: a caller gets what its action asks (Jouni, 2026-12-28).
 *   2026-12-26 — The app recorded as a caller has the sign-in its call needed.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../src/storage/interface.js';
import type { UsageCallRecord } from '../../src/storage/types/usage.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { keepExtensionCallersOnce, EXTENSION_CALLER_KEEP_KEY, type CallerKeepResult } from '../../src/services/scope-keep/caller-scope-keep.js';
import { readAppScopeAllowance, writeAppScopeAllowance, APP_SCOPE_ALLOWANCE_SPEC } from '../../src/services/app-record/scope-allowance-store.js';
import { readAccountEvents } from '../../src/services/account/events.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('extension-caller-keep');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const READ_SCRIPT = 'export default async function(ctx, input){ const f = await ctx.files.read(input.ref); return { found: !!f }; }';
const PUBLISH_SCRIPT = 'export default async function(ctx, input){ const dp = ctx.datapackage; return dp.publish({ name: input.name, resources: [] }); }';
const ROWS_SCRIPT = "export default async function(ctx, input){ return ctx.datapackage.rows(input.ref, 'rows'); }";
const PLAIN_SCRIPT = 'export default async function(ctx, input){ const files = [1]; return { read: files.length, rows: 1, publish: false }; }';
const PUBLISH_WORDS = ['memory:write', 'storage:write'];

/** When the node of this test began to record REST calls, and when the calls and the principals are from. */
const RECORDED = '2026-12-02T08:00:00.000Z';
const MADE = '2026-12-10T08:00:00.000Z';
const CALLED = '2026-12-11T08:00:00.000Z';
const LONG_AGO = '2020-01-05T08:00:00.000Z';
const BEFORE = '2026-12-20T08:00:00.000Z';
const AFTER = '2026-12-21T08:00:00.000Z';

describe.each(names)('the callers of an extension that reads files or publishes packages, %s', (backend) => {
  const t = randomUUID().slice(0, 8);
  const NODE = `keep-${t}`;
  const alice = `alice${t}`, bob = `bob${t}`, carol = `carol${t}`;
  const reader = `reader-${t}`, publisher = `publisher-${t}`, plain = `plain-${t}`, tables = `tables-${t}`, moved = `moved-${t}`, bobs = `bobs-${t}`;
  let storage: Storage;
  let config: AimeatConfig;
  let result: CallerKeepResult;

  async function extension(name: string, owner: string, actions: Record<string, string>, version = '1.0.0'): Promise<void> {
    await storage.createExtension({
      name, version, description: 'd', author: owner, status: 'active', active: true, requiredApis: [], limits: {}, federation: {}, config: {},
      actions: Object.entries(actions).map(([id, scriptContent]) => ({ id, method: 'POST', path: `/${id}`, inputSchema: {}, outputSchema: {}, scriptContent })),
      installedBy: owner, installedByPrincipal: owner, installedAt: LONG_AGO,
    } as never);
  }
  async function publish(name: string, code: string, scopes: string | null = 'ext:invoke', createdAt = MADE, head = ''): Promise<void> {
    const meta = scopes === null ? '' : `<meta name="aimeat-scopes" content="${scopes}">`;
    const data = Buffer.from(`<html><head>${meta}<script src="/v1/libs/aimeat-auth.js"></script>${head}</head><body><script>${code}</script></body></html>`);
    await storage.createApp({
      ownerGaii: `${alice}@${NODE}`, ownerName: alice, filename: `${name}.html`, versionNumber: 1,
      manifest: { name, description: 'd', version: '1.0.0', author: alice, category: 'tool', tags: [] } as never,
      mimeType: 'text/html', size: data.length, data, createdAt,
    });
  }
  async function grant(name: string): Promise<void> {
    await storage.createAppGrant({
      grantId: `g-${name}-${t}`, app: `${alice}/${name}.html`, appName: name, appOrigin: 'https://x.node.test', owner: bob, gaii: `${bob}@${NODE}`,
      scopes: ['ext:invoke'], refreshTokenHash: null, createdAt: MADE, lastUsedAt: null, revoked: false,
    } as never);
  }
  const grantScopes = async (name: string) => (await storage.getAppGrant(`g-${name}-${t}`))!.scopes;
  const wordsOf = async (name: string) => (await readAppScopeAllowance(storage, `${alice}/${name}.html`))?.words.slice().sort() ?? null;

  const gaii = (name: string, owner = bob) => `${name}#${owner}@${NODE}`;
  const geai = (app: string, owner = bob) => `eco:${app}#${owner}@${NODE}`;
  async function agent(name: string, scopes = ['ext:invoke'], owner = bob, createdAt = MADE): Promise<void> {
    await storage.createAgent({
      name, owner, gaii: gaii(name, owner), publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
      defaultScopes: scopes, createdAt, lastSeen: createdAt,
    } as never);
  }
  async function called(actor: string, surface: 'extension' | 'http' | 'mcp', what: string, over: Partial<UsageCallRecord> = {}): Promise<void> {
    const owner = actor.slice(actor.indexOf('#') + 1);
    await storage.appendUsageCall([{
      id: randomUUID(), ts: CALLED, ownerGhii: owner, actorGaii: actor, actorKind: 'agent', surface,
      coordinate: surface === 'extension' ? what : surface === 'http' ? 'POST /v1/ext/:extName/:actionId' : 'aimeat_extension_invoke',
      appId: '', counterpartyGhii: '', outcome: 'ok', reason: '', durationMs: 0, answerChars: 0, chargedUnits: 0, unit: '', currency: '',
      entitlementId: '', runId: '', meta: surface === 'http' ? { target: what } : {}, ...over,
    }]);
  }
  const agentScopes = async (name: string) => (await storage.getAgent(gaii(name)))!.defaultScopes!;

  beforeAll(async () => {
    setThisNodeId(null);
    storage = storageOf(backend) as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
    for (const name of [alice, bob, carol]) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: LONG_AGO } as never);

    await extension(reader, alice, { fetch: READ_SCRIPT });
    await extension(publisher, alice, { release: PUBLISH_SCRIPT, list: PLAIN_SCRIPT });
    await extension(tables, alice, { query: ROWS_SCRIPT });
    await extension(plain, alice, { count: PLAIN_SCRIPT });
    await extension(`${bob}/${bobs}`, bob, { fetch: READ_SCRIPT, release: PUBLISH_SCRIPT });
    // The live version reads nothing; the version kept before it published.
    await extension(moved, alice, { release: PLAIN_SCRIPT }, '2.0.0');
    await storage.saveComponentVersion({
      kind: 'extension', name: moved, version: '1.0.0', createdAt: LONG_AGO, createdBy: alice,
      snapshot: { version: '1.0.0', actions: [{ id: 'release', method: 'POST', path: '/release', inputSchema: {}, outputSchema: {}, scriptContent: PUBLISH_SCRIPT }] },
    } as never);
    await storage.setCortexLibFile(`lib-${t}`, 'core.js', `window.Lib = { save: n => AIMEAT.data.action('${publisher}', 'release', { name: n }) };`);
    await storage.createCortexExtension({
      name: `lib-${t}`, namespace: alice, shortName: `lib-${t}`, apiVersion: 'v1', version: '1.0.0', description: 'd', author: alice, tags: [], labels: {},
      status: 'active', visibility: 'public', installedAt: LONG_AGO, installedBy: alice, manifest: '', components: [],
      activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: ['core.js'] },
    } as never);

    await publish('path', `session.fetch('/v1/ext/${reader}/fetch', { method: 'POST' });`);
    await publish('action', `AIMEAT.data.action('${alice}/${publisher}', 'release', {});`);
    await publish('constant', `const EXT = '${publisher}'; const run = (id, input) => session.fetch('/v1/ext/' + EXT + '/' + id, { method: 'POST' }); run('release');`);
    await publish('encoded', `session.fetch(\`/v1/ext/${alice}%2F${reader}/fetch\`, { method: 'POST' });`);
    await publish('library', 'Lib.save("x");', 'ext:invoke', MADE, `<script src="/v1/cortex/lib-${t}/libs/core.js"></script>`);
    await publish('pinned', `AIMEAT.data.action('${moved}@1.0.0', 'release', {});`);
    await publish('unpinned', `AIMEAT.data.action('${moved}', 'release', {});`);
    await publish('built', "AIMEAT.data.action(settings.ext, settings.action, {});");
    await publish('mentions', `AIMEAT.data.action('${plain}', 'count', {}); const topics = ['${publisher}'];`);
    await publish('nocall', `const names = ['${publisher}']; show(names, 'release');`);
    await publish('declares', `AIMEAT.data.action('${publisher}', 'release', {});`, 'ext:invoke storage:write memory:write');
    await publish('defaults', `AIMEAT.data.action('${reader}', 'fetch', {});`, null);
    await publish('onepackage', `AIMEAT.data.action('${tables}', 'query', {});`, 'ext:invoke datapackage:read:sales');
    await publish('tables', `AIMEAT.data.action('${tables}', 'query', {});`);
    await publish('removed', `AIMEAT.data.action('${publisher}', 'release', {});`);
    await writeAppScopeAllowance(storage, { spec: APP_SCOPE_ALLOWANCE_SPEC, appId: `${alice}/removed.html`, words: [], removed: ['storage:write'], evidence: [], at: MADE });
    await publish('later', `AIMEAT.data.action('${publisher}', 'release', {});`, 'ext:invoke', AFTER);
    await grant('path');
    await grant('built');
    await grant('constant');
    await storage.updateAppGrant(`g-constant-${t}`, { scopesFixedAt: MADE });
    // An app whose code does not show the extension's name, and which the node recorded calling it.
    await called(geai('built-html'), 'extension', `${publisher}/release`);

    await agent('foreign'); await called(gaii('foreign'), 'extension', `${reader}/fetch`);
    await agent('both'); await called(gaii('both'), 'extension', `${reader}/fetch`); await called(gaii('both'), 'extension', `${publisher}/release`);
    await agent('own'); await called(gaii('own'), 'http', `${bob}/${bobs}/release`);
    await agent('instance'); await called(gaii('instance'), 'http', `${bobs}/main/release`, { coordinate: 'POST /v1/ext/:extName/:instanceId/:actionId' });
    await agent('chat'); await called(gaii('chat'), 'mcp', '');
    await agent('older'); await called(gaii('older'), 'http', `${moved}@1.0.0/release`);
    await agent('silent');
    await agent('harmless'); await called(gaii('harmless'), 'extension', `${plain}/count`);
    await agent('refused'); await called(gaii('refused'), 'extension', `${reader}/fetch`, { outcome: 'refused' });
    await agent('holder', ['ext:invoke', 'storage:read']); await called(gaii('holder'), 'extension', `${reader}/fetch`);
    await agent('nocalls', ['memory:read']); await called(gaii('nocalls'), 'extension', `${reader}/fetch`);
    await agent('newer', ['ext:invoke'], bob, AFTER); await called(gaii('newer'), 'extension', `${reader}/fetch`, { ts: AFTER });
    await agent('before-records', ['ext:invoke'], bob, LONG_AGO);
    await agent('before-records-carol', ['ext:invoke'], carol, LONG_AGO);
    for (const [app, status, action] of [['radio', 'active', 'fetch'], ['press', 'active', 'release'], ['waiting', 'pending', 'fetch']] as const) {
      await storage.createEcosystemApp({
        app, owner: bob, geai: geai(app), publicKey: 'pk', scopes: ['ext:invoke'], status, morselBalance: 0, createdAt: MADE, updatedAt: MADE, lastSeen: MADE,
      } as never);
      await called(geai(app), 'http', `${bobs}/${action}`);
    }
    const pat = (id: string, over: Record<string, unknown> = {}) => storage.createPat({
      id: `${id}-${t}`, tokenHash: `${id}-${t}`, label: id, owner: bob, scopes: ['ext:invoke'], grantOwner: false, grantOperator: false, readOwnerData: false,
      gaii: gaii(`apptester-${id}`), createdAt: MADE, expiresAt: null, lastUsedAt: null, revoked: false, ...over,
    } as never);
    await pat('script'); await called(gaii('apptester-script'), 'extension', `${publisher}/release`);
    await pat('idle');
    await pat('full', { grantOwner: true, scopes: [], gaii: `${bob}@${NODE}` });
    // The first REST call the node recorded, by nobody the test asks about.
    await called(gaii('someone', carol), 'http', 'x/y', { ts: RECORDED, coordinate: 'POST /v1/memory' });

    result = await keepExtensionCallersOnce(storage, config, { existedBefore: BEFORE });
  }, 120_000);

  it('gives an app the words of the extension it calls, however the code names it', async () => {
    expect(result.ran).toBe(true);
    expect(await wordsOf('path')).toEqual(['storage:read']);
    expect(await wordsOf('encoded')).toEqual(['storage:read']);
    expect(await wordsOf('tables')).toEqual(['storage:read']);
    for (const app of ['action', 'constant', 'library', 'pinned', 'built']) expect(await wordsOf(app), app).toEqual(PUBLISH_WORDS);
    expect(await grantScopes('path')).toEqual(['ext:invoke', 'storage:read']);
  });

  it('gives nothing to another app, a removed word, a narrowed grant and an app published later', async () => {
    for (const app of ['unpinned', 'mentions', 'nocall', 'declares', 'defaults', 'onepackage', 'later']) expect(await wordsOf(app), app).toBeNull();
    expect(await wordsOf('removed')).toEqual(['memory:write']);
    expect(await grantScopes('constant')).toEqual(['ext:invoke']);
  });

  it('gives an agent the words of the extensions it called', async () => {
    expect(await agentScopes('foreign')).toEqual(['ext:invoke', 'storage:read']);
    expect((await agentScopes('both')).slice().sort()).toEqual(['ext:invoke', 'memory:write', 'storage:read', 'storage:write']);
    // Its owner's own extension does not ask it for the read word, so it is not given one.
    for (const name of ['own', 'instance', 'chat', 'older', 'before-records']) expect((await agentScopes(name)).slice().sort(), name).toEqual(['ext:invoke', ...PUBLISH_WORDS]);
  });

  it('gives an agent without such a call nothing', async () => {
    for (const name of ['silent', 'harmless', 'refused', 'newer']) expect(await agentScopes(name), name).toEqual(['ext:invoke']);
    expect(await agentScopes('holder')).toEqual(['ext:invoke', 'storage:read']);
    expect(await agentScopes('nocalls')).toEqual(['memory:read']);
    // From before the records, in an account with no such extension of its own.
    expect((await storage.getAgent(gaii('before-records-carol', carol)))!.defaultScopes).toEqual(['ext:invoke']);
  });

  it('gives an ecosystem app the read word in its owner\'s extension too, and an access token its words', async () => {
    expect((await storage.getEcosystemApp(geai('radio')))!.scopes.slice().sort()).toEqual(['ext:invoke', 'storage:read']);
    // It called the action that publishes, so it keeps the write words too.
    expect((await storage.getEcosystemApp(geai('press')))!.scopes.slice().sort()).toEqual(['ext:invoke', ...PUBLISH_WORDS]);
    expect((await storage.getEcosystemApp(geai('waiting')))!.scopes).toEqual(['ext:invoke']);
    const scopes = async (id: string) => (await storage.getPatById(`${id}-${t}`))!.scopes.slice().sort();
    expect(await scopes('script')).toEqual(['ext:invoke', ...PUBLISH_WORDS]);
    expect(await scopes('idle')).toEqual(['ext:invoke']);
    expect(await scopes('full')).toEqual([]);
  });

  it('writes a token\'s scopes only over the list that was read, and never a revoked token\'s', async () => {
    const id = `idle-${t}`;
    expect(await storage.setPatScopesIf(id, ['memory:read'], ['x:y'])).toBe(false);
    expect(await storage.setPatScopesIf(id, ['ext:invoke'], ['ext:invoke', 'memory:read'])).toBe(true);
    expect((await storage.getPatById(id))!.scopes).toEqual(['ext:invoke', 'memory:read']);
    await storage.revokePat(id, bob);
    expect(await storage.setPatScopesIf(id, ['ext:invoke', 'memory:read'], [])).toBe(false);
  });

  it('tells the owners and the operator, and runs once', async () => {
    const lines = async (owner: string) => (await readAccountEvents(storage, `${owner}@${NODE}`)).filter(e => e.subject === EXTENSION_CALLER_KEEP_KEY);
    expect((await lines(alice)).map(e => e.kind)).toEqual(['app_scope_words_kept']);
    const bobsLines = await lines(bob);
    expect(bobsLines.map(e => [e.kind, e.link, e.data?.what ?? '']).sort()).toEqual([
      ['scope_words_kept', '/v1/profile?tab=access', 'token'], ['scope_words_kept', '/v1/profile?tab=agents', ''],
    ]);
    const { items } = await listSecurityIncidents(storage, config);
    const told = items.filter(i => i.type === 'scope_words_kept' && i.detail?.includes(`${alice}/path.html (storage:read)`));
    expect(told).toHaveLength(1);
    expect(told[0].detail).toContain(`foreign of ${bob} (storage:read)`);

    await publish('second', `AIMEAT.data.action('${publisher}', 'release', {});`);
    expect((await keepExtensionCallersOnce(storage, config)).ran).toBe(false);
    expect(await wordsOf('second')).toBeNull();
  });
});
