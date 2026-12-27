/**
 * @file test/unit/extension-caller-keep-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proofs against services/scope-keep/caller-scope-keep.ts: who the once-only step takes as an
 *   earlier caller of an extension, and who is told when its first run stops halfway. The calls run through
 *   the real invokeExtensionAction and enforcePaywall, so the usage rows are the ones the node writes.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-caller-keep-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import type { ExtensionInvokeCaller } from '../../src/services/extension/invoke.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { invokeExtensionAction } from '../../src/services/extension/invoke.js';
import { enforcePaywall } from '../../src/services/extension-access/paywall.js';
import { createRefusalRecorder } from '../../src/services/extension-access/metered-response.js';
import { keepExtensionCallersOnce, EXTENSION_CALLER_KEEP_KEY } from '../../src/services/scope-keep/caller-scope-keep.js';
import { readAppScopeAllowance } from '../../src/services/app-record/scope-allowance-store.js';
import { readAccountEvents } from '../../src/services/account/events.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';
import { flushUsageBuffer, initUsageBuffer, recordUsageCall, resetUsageBuffer } from '../../src/services/usage/usage-buffer.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'keep-records-node';
const LONG_AGO = '2020-01-05T08:00:00.000Z';
const MADE = '2026-12-10T08:00:00.000Z';
/** Reads a file only when it is asked for one, so a call without a reference runs under the new rule too. */
const READS = 'export default async function(ctx, input){ if (input.ref) { const f = await ctx.files.read(input.ref); return { found: !!f }; } return { ready: true }; }';

let storage: Storage & { close(): void };
let config: AimeatConfig;

const gaii = (name: string, owner: string) => `${name}#${owner}@${NODE}`;
async function extension(name: string, owner: string): Promise<void> {
  await storage.createExtension({
    name, version: '1.0.0', description: 'd', author: owner, status: 'active', active: true, requiredApis: [], federation: {}, config: {},
    limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 100 },
    actions: [{ id: 'fetch', method: 'POST', path: '/fetch', inputSchema: {}, outputSchema: {}, scriptContent: READS }],
    installedBy: owner, installedByPrincipal: owner, installedAt: LONG_AGO,
  } as never);
}
async function agent(name: string, owner: string): Promise<void> {
  await storage.createAgent({
    name, owner, gaii: gaii(name, owner), publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
    defaultScopes: ['ext:invoke'], createdAt: MADE, lastSeen: MADE,
  } as never);
}
async function app(owner: string, filename: string, code: string): Promise<void> {
  const data = Buffer.from(`<html><head><meta name="aimeat-scopes" content="ext:invoke"><script src="/v1/libs/aimeat-auth.js"></script></head><body><script>${code}</script></body></html>`);
  await storage.createApp({
    ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename, versionNumber: 1,
    manifest: { name: filename, description: 'd', version: '1.0.0', author: owner, category: 'tool', tags: [] } as never,
    mimeType: 'text/html', size: data.length, data, createdAt: MADE,
  });
}
/** aimeat_extension_invoke as src/mcp/extensions.ts runs it, and the row src/mcp/tool-usage-wrap.ts writes for the tool. */
async function callOverMcp(name: string, owner: string, ext: string): Promise<void> {
  const caller: ExtensionInvokeCaller = {
    gaii: gaii(name, owner), metered: gaii(name, owner), owner, kind: 'agent', roles: ['agent'], scopes: ['ext:invoke'], appGrantId: null,
  };
  const startedAt = Date.now();
  const out = await invokeExtensionAction({
    config, storage, enforcePaywall, extRef: ext, actionId: 'fetch', input: {}, caller, paywall: { res: createRefusalRecorder() },
  });
  expect(out.kind, JSON.stringify(out)).toBe('ok');
  recordUsageCall({ ownerGhii: `${owner}@${NODE}`, actorGaii: gaii(name, owner), actorKind: 'agent', surface: 'mcp', coordinate: 'aimeat_extension_invoke', outcome: 'ok', durationMs: Date.now() - startedAt });
}
const row = (over: Record<string, unknown>) => storage.appendUsageCall([{
  id: `row-${Math.random()}`, ts: '2026-12-11T08:00:00.000Z', ownerGhii: `bob@${NODE}`, actorGaii: `bob@${NODE}`, actorKind: 'agent', surface: 'http',
  coordinate: 'POST /v1/memory', appId: '', counterpartyGhii: '', outcome: 'ok', reason: '', durationMs: 0, answerChars: 0, chargedUnits: 0,
  unit: '', currency: '', entitlementId: '', runId: '', meta: {}, ...over,
} as never]);
const scopesOf = async (name: string, owner: string) => (await storage.getAgent(gaii(name, owner)))!.defaultScopes;

beforeEach(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as never;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
  for (const name of ['alice', 'bob', 'carol']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: LONG_AGO } as never);
  resetUsageBuffer();
  initUsageBuffer(storage);
  // The node recorded REST calls before the agents of these tests were made.
  await row({ ts: '2026-12-02T08:00:00.000Z' });
});
afterEach(() => { resetUsageBuffer(); storage.close(); });

describe('who the step takes as an earlier caller', () => {
  it('an agent that called another account\'s free extension over MCP keeps its use', async () => {
    await extension('reader', 'alice');
    await agent('caller', 'bob');
    await callOverMcp('caller', 'bob', 'reader');
    await flushUsageBuffer();
    const rows = await storage.listOwnerUsageCalls({ ownerGhii: `bob@${NODE}`, archive: false, limit: 50 });
    const recorded = rows.filter(r => r.actorGaii === gaii('caller', 'bob')).map(r => `${r.surface} ${r.coordinate} ${r.outcome} ${r.reason}`).sort();
    await new Promise(r => setTimeout(r, 20));
    expect((await keepExtensionCallersOnce(storage, config)).ran).toBe(true);
    expect(await scopesOf('caller', 'bob'), `the rows of the call: ${JSON.stringify(recorded)}`).toEqual(['ext:invoke', 'storage:read']);
  });

  it('a call the paywall refused, and one of a second agent at that moment, give nobody the use', async () => {
    await extension('reader', 'alice');
    await agent('refused', 'bob');
    await agent('other', 'bob');
    const decision = { surface: 'extension', coordinate: 'reader/fetch', outcome: 'refused', reason: 'no_right' };
    await row({ ...decision, actorGaii: gaii('refused', 'bob') });
    await row({ surface: 'mcp', coordinate: 'aimeat_extension_invoke', actorGaii: gaii('refused', 'bob'), outcome: 'error', durationMs: 40, ts: '2026-12-11T08:00:00.020Z' });
    await row({ surface: 'mcp', coordinate: 'aimeat_extension_invoke', actorGaii: gaii('other', 'bob'), durationMs: 40, ts: '2026-12-11T08:00:00.020Z' });
    await keepExtensionCallersOnce(storage, config);
    expect(await scopesOf('refused', 'bob')).toEqual(['ext:invoke']);
    expect(await scopesOf('other', 'bob')).toEqual(['ext:invoke']);
  });

  it('a hosted app\'s free REST call counts for the app, and a free call from before REST was recorded', async () => {
    await extension('reader', 'alice');
    await app('carol', 'board.html', 'AIMEAT.data.action(settings.ext, settings.action, {});');
    await storage.createAppGrant({
      grantId: 'g-board', app: 'carol/board.html', appName: 'board', appOrigin: 'https://carol.node.test', owner: 'bob', gaii: `bob@${NODE}`,
      scopes: ['ext:invoke'], refreshTokenHash: null, createdAt: MADE, lastUsedAt: null, revoked: false,
    } as never);
    const decision = { surface: 'extension', coordinate: 'reader/fetch', outcome: 'refused', reason: 'no_right' };
    await row({ ...decision, actorGaii: `eco:board-html#bob@${NODE}`, actorKind: 'app' });
    await row({ actorKind: 'app', coordinate: 'POST /v1/ext/:extName/:actionId', meta: { target: 'reader/fetch' }, durationMs: 40, ts: '2026-12-11T08:00:00.020Z' });
    await agent('early', 'bob');
    await row({ ...decision, actorGaii: gaii('early', 'bob'), ts: '2026-12-01T08:00:00.000Z' });
    await keepExtensionCallersOnce(storage, config);
    expect((await readAppScopeAllowance(storage, 'carol/board.html'))?.words).toEqual(['storage:read']);
    expect((await storage.getAppGrant('g-board'))!.scopes).toEqual(['ext:invoke', 'storage:read']);
    expect(await scopesOf('early', 'bob')).toEqual(['ext:invoke', 'storage:read']);
  });

  it('another account\'s app with the same file name, which called nothing, gets nothing', async () => {
    await extension('reader', 'alice');
    await app('alice', 'notes.html', 'AIMEAT.data.action(settings.ext, settings.action, {});');
    await app('carol', 'notes.html', 'document.title = "my notes";');
    const grant = (id: string, owner: string) => storage.createAppGrant({
      grantId: id, app: `${owner}/notes.html`, appName: 'notes', appOrigin: `https://${owner}.node.test`, owner: 'bob', gaii: `bob@${NODE}`,
      scopes: ['ext:invoke'], refreshTokenHash: null, createdAt: MADE, lastUsedAt: null, revoked: false,
    } as never);
    await grant('g-alice', 'alice');
    await grant('g-carol', 'carol');
    // Alice's app called the extension for bob. A contract settled it, so the row says ok.
    await row({ actorGaii: `eco:notes-html#bob@${NODE}`, actorKind: 'app', surface: 'extension', coordinate: 'reader/fetch' });
    await keepExtensionCallersOnce(storage, config);
    expect((await readAppScopeAllowance(storage, 'alice/notes.html'))?.words).toEqual(['storage:read']);
    expect((await storage.getAppGrant('g-carol'))!.scopes, 'bob\'s grant to carol\'s app').toEqual(['ext:invoke']);
    expect(await readAppScopeAllowance(storage, 'carol/notes.html'), 'the allowance of carol\'s app').toBeNull();
  });
});

describe('a first run that stops halfway', () => {
  it('the next run tells the owner and the operator about the agent that got a word', async () => {
    await extension('reader', 'alice');
    await agent('caller', 'bob');
    await row({ actorGaii: gaii('caller', 'bob'), surface: 'extension', coordinate: 'reader/fetch' });
    const list = storage.listAppsWithContent.bind(storage);
    storage.listAppsWithContent = async () => { throw new Error('the database went away'); };
    await expect(keepExtensionCallersOnce(storage, config)).rejects.toThrow('went away');
    storage.listAppsWithContent = list;
    expect((await keepExtensionCallersOnce(storage, config)).ran).toBe(true);
    expect(await scopesOf('caller', 'bob')).toEqual(['ext:invoke', 'storage:read']);
    const lines = (await readAccountEvents(storage, `bob@${NODE}`)).filter(e => e.subject === EXTENSION_CALLER_KEEP_KEY);
    expect.soft(lines.map(e => e.kind), 'the line in bob\'s feed').toEqual(['scope_words_kept']);
    const { items } = await listSecurityIncidents(storage, config);
    expect.soft(items.filter(i => i.type === 'scope_words_kept'), 'the operator\'s incident').toHaveLength(1);
  });
});
