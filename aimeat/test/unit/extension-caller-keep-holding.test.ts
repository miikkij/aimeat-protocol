/**
 * @file test/unit/extension-caller-keep-holding.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may keep a use of an extension in services/scope-keep/caller-scope-keep.ts: only a
 *   credential that holds ext:invoke, which POST /v1/ext asks. An app that never asked for it, and a grant
 *   that does not hold it, get no word from the step; a word its owner took off an agent between two runs
 *   of the step stays off. And the repair (caller-scope-repair.ts) on a node that ran the step before that
 *   rule: it takes back the words nobody could have used, keeps the ones a person approved or could use,
 *   and names on the Security page what its evidence does not decide.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-caller-keep-holding.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 86).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { keepExtensionCallersOnce, EXTENSION_CALLER_KEEP_KEY } from '../../src/services/scope-keep/caller-scope-keep.js';
import { CALLER_SCOPE_REPAIR_INCIDENT_TYPE, repairExtensionCallerScopesOnce } from '../../src/services/scope-keep/caller-scope-repair.js';
import { decideIncidentCase } from '../../src/services/incident-acts/decisions.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';
import { APP_SCOPE_ALLOWANCE_SPEC, readAppScopeAllowance, writeAppScopeAllowance } from '../../src/services/app-record/scope-allowance-store.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'keep-holding-node';
const LONG_AGO = '2020-01-05T08:00:00.000Z';
const MADE = '2026-12-10T08:00:00.000Z';
const CALLED = '2026-12-11T08:00:00.000Z';
const READS = 'export default async function(ctx, input){ const f = await ctx.files.read(input.ref); return { found: !!f }; }';
const CALLS_READER = "session.fetch('/v1/ext/reader/fetch', { method: 'POST' });";

let storage: Storage & { close(): void };
let config: AimeatConfig;

const gaii = (name: string) => `${name}#bob@${NODE}`;
async function app(filename: string, scopes: string, code: string, over: { versionNumber?: number; createdAt?: string } = {}): Promise<void> {
  const data = Buffer.from(`<html><head><meta name="aimeat-scopes" content="${scopes}"><script src="/v1/libs/aimeat-auth.js"></script></head><body><script>${code}</script></body></html>`);
  await storage.createApp({
    ownerGaii: `carol@${NODE}`, ownerName: 'carol', filename, versionNumber: 1,
    manifest: { name: filename, description: 'd', version: '1.0.0', author: 'carol', category: 'tool', tags: [] } as never,
    mimeType: 'text/html', size: data.length, data, createdAt: MADE, ...over,
  });
}
const grant = (id: string, file: string, scopes: string[], over: Record<string, unknown> = {}) => storage.createAppGrant({
  grantId: id, app: `carol/${file}`, appName: file, appOrigin: 'https://carol.node.test', owner: 'bob', gaii: `bob@${NODE}`,
  scopes, refreshTokenHash: null, createdAt: MADE, lastUsedAt: null, revoked: false, ...over,
} as never);
const grantScopes = async (id: string) => (await storage.getAppGrant(id))!.scopes;
const words = async (file: string) => (await readAppScopeAllowance(storage, `carol/${file}`))?.words ?? null;
const agent = (name: string) => storage.createAgent({
  name, owner: 'bob', gaii: gaii(name), publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
  defaultScopes: ['ext:invoke'], createdAt: MADE, lastSeen: MADE,
} as never);
const row = (over: Record<string, unknown>) => storage.appendUsageCall([{
  id: `row-${Math.random()}`, ts: CALLED, ownerGhii: `bob@${NODE}`, actorGaii: `bob@${NODE}`, actorKind: 'agent', surface: 'http',
  coordinate: 'POST /v1/memory', appId: '', counterpartyGhii: '', outcome: 'ok', reason: '', durationMs: 0, answerChars: 0, chargedUnits: 0,
  unit: '', currency: '', entitlementId: '', runId: '', meta: {}, ...over,
} as never]);

beforeEach(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as never;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
  for (const name of ['alice', 'bob', 'carol', 'dave', 'erin']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: LONG_AGO } as never);
  await storage.createExtension({
    name: 'reader', version: '1.0.0', description: 'd', author: 'alice', status: 'active', active: true, requiredApis: [], federation: {}, config: {}, limits: {},
    actions: [{ id: 'fetch', method: 'POST', path: '/fetch', inputSchema: {}, outputSchema: {}, scriptContent: READS }],
    installedBy: 'alice', installedByPrincipal: 'alice', installedAt: LONG_AGO,
  } as never);
  // The node recorded REST calls before the agents of these tests were made.
  await row({ ts: '2026-12-02T08:00:00.000Z' });
});
afterEach(() => { storage.close(); });

describe('the step gives a word only where ext:invoke is held', () => {
  it('an app that never asked for ext:invoke gets no word, whatever its code names', async () => {
    await app('clock.html', 'memory:read', `if (0) ${CALLS_READER}`);
    await grant('g-clock', 'clock.html', ['memory:read']);
    expect((await keepExtensionCallersOnce(storage, config)).apps).toEqual([]);
    expect(await grantScopes('g-clock')).toEqual(['memory:read']);
    expect(await words('clock.html')).toBeNull();
  });

  it('a grant without ext:invoke gets none from an app that asks for it', async () => {
    await app('board.html', 'ext:invoke', CALLS_READER);
    await grant('g-with', 'board.html', ['ext:invoke']);
    await grant('g-without', 'board.html', ['memory:read'], { owner: 'dave', gaii: `dave@${NODE}` });
    await keepExtensionCallersOnce(storage, config);
    expect(await words('board.html')).toEqual(['storage:read']);
    expect(await grantScopes('g-with')).toEqual(['ext:invoke', 'storage:read']);
    expect(await grantScopes('g-without')).toEqual(['memory:read']);
  });

  it('an app that holds ext:invoke from an earlier step, and one whose holder added it, keep their use', async () => {
    await app('earlier.html', 'memory:read', CALLS_READER);
    await writeAppScopeAllowance(storage, { spec: APP_SCOPE_ALLOWANCE_SPEC, appId: 'carol/earlier.html', words: ['ext:invoke'], removed: [], evidence: [], at: MADE });
    await grant('g-earlier', 'earlier.html', ['memory:read', 'ext:invoke']);
    await app('added.html', 'memory:read', CALLS_READER);
    await grant('g-added', 'added.html', ['memory:read', 'ext:invoke'], { ownerAddedScopes: ['ext:invoke'] });
    await keepExtensionCallersOnce(storage, config);
    expect(await words('earlier.html')).toEqual(['ext:invoke', 'storage:read']);
    expect(await grantScopes('g-earlier')).toEqual(['memory:read', 'ext:invoke', 'storage:read']);
    expect(await words('added.html')).toEqual(['storage:read']);
    expect(await grantScopes('g-added')).toEqual(['memory:read', 'ext:invoke', 'storage:read']);
  });
});

describe('a step that stopped halfway runs again', () => {
  it('a word the owner removed meanwhile stays off, and an agent it did not reach gets its word', async () => {
    await agent('first');
    await agent('second');
    for (const name of ['first', 'second']) await row({ actorGaii: gaii(name), surface: 'extension', coordinate: 'reader/fetch' });
    const real = storage.setAgentScopesIf.bind(storage);
    let writes = 0;
    storage.setAgentScopesIf = async (...args) => { if (++writes > 1) throw new Error('the database went away'); return real(...args); };
    await expect(keepExtensionCallersOnce(storage, config)).rejects.toThrow('went away');
    storage.setAgentScopesIf = real;
    const scopesOf = async (name: string) => (await storage.getAgent(gaii(name)))!.defaultScopes!;
    const reached = (await scopesOf('first')).includes('storage:read') ? 'first' : 'second';
    const missed = reached === 'first' ? 'second' : 'first';
    expect(await scopesOf(reached)).toEqual(['ext:invoke', 'storage:read']);
    expect(await storage.setAgentScopesIf(gaii(reached), ['ext:invoke', 'storage:read'], ['ext:invoke'])).toBe(true);

    expect((await keepExtensionCallersOnce(storage, config)).ran).toBe(true);
    expect(await scopesOf(reached), 'the agent whose owner took the word away').toEqual(['ext:invoke']);
    expect(await scopesOf(missed), 'the agent the first run did not reach').toEqual(['ext:invoke', 'storage:read']);
    expect((await storage.getMemory(`system@${NODE}`, EXTENSION_CALLER_KEEP_KEY))?.value).toMatchObject({ holding: 'ext:invoke' });
  });
});

describe('the repair of a node that ran the step before the rule', () => {
  /** When the step ran on this node, and a time after it. */
  const RAN = '2026-12-25T20:00:00.000Z';
  const LATER = '2026-12-27T08:00:00.000Z';
  const GIVEN = ['memory:read', 'storage:read'];

  /** What the step left behind for these apps: its record, and storage:read on each app's own list. */
  async function stepRan(files: string[], more: Record<string, unknown> = {}): Promise<void> {
    await storage.setMemory({
      key: EXTENSION_CALLER_KEEP_KEY, ownerGaii: `system@${NODE}`, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: RAN, updatedAt: RAN,
      value: { at: RAN, apps: files.map(f => ({ id: `carol/${f}`, words: ['storage:read'], grants: 1 })), agents: [], ecosystemApps: [], tokens: [], functions: [], ...more },
    } as never);
    for (const f of files) {
      await writeAppScopeAllowance(storage, {
        spec: APP_SCOPE_ALLOWANCE_SPEC, appId: `carol/${f}`, words: ['provenance:write', 'storage:read'], removed: [], at: RAN,
        evidence: [{ word: 'storage:read', source: 'app', evidence: 'calls the extension reader' }, { word: 'provenance:write', source: 'app', evidence: 'x' }],
      });
    }
  }
  const of = (owner: string, more: Record<string, unknown> = {}) => ({ owner, gaii: `${owner}@${NODE}`, ...more });
  const repair = () => repairExtensionCallerScopesOnce(storage, config);
  const incident = async () => (await listSecurityIncidents(storage, config)).items.filter(i => i.type === CALLER_SCOPE_REPAIR_INCIDENT_TYPE);

  it('takes the words off the app\'s list and off every sign-in that could not use them, and runs once', async () => {
    await app('clock.html', 'memory:read', CALLS_READER);
    await stepRan(['clock.html']);
    await grant('g-quiet', 'clock.html', GIVEN, of('bob'));
    await grant('g-daily', 'clock.html', GIVEN, of('dave', { lastUsedAt: LATER }));
    expect(await repair()).toMatchObject({ ran: true, apps: [{ id: 'carol/clock.html', words: ['storage:read'], grants: 2, list: true }], undecided: [], gone: [] });
    expect(await grantScopes('g-quiet')).toEqual(['memory:read']);
    expect(await grantScopes('g-daily')).toEqual(['memory:read']);
    expect(await words('clock.html'), 'a word of another step stays').toEqual(['provenance:write']);
    expect((await incident()).map(i => [i.status, i.entries ?? null])).toEqual([['resolved', null]]);

    await storage.updateAppGrant('g-quiet', { scopes: GIVEN });
    expect((await repair()).ran).toBe(false);
    expect(await grantScopes('g-quiet')).toEqual(GIVEN);
  });

  it('keeps every use: the app and the sign-ins that hold ext:invoke, and what a person approved', async () => {
    await app('board.html', 'ext:invoke memory:read', CALLS_READER);
    await app('radio.html', 'memory:read', CALLS_READER);
    await stepRan(['board.html', 'radio.html']);
    await grant('g-uses', 'board.html', ['ext:invoke', ...GIVEN], of('bob', { lastUsedAt: LATER }));
    await grant('g-new', 'radio.html', GIVEN, of('bob', { createdAt: LATER, lastUsedAt: LATER }));
    await grant('g-hand', 'radio.html', GIVEN, of('dave', { ownerAddedScopes: ['storage:read'] }));
    await grant('g-fixed', 'radio.html', GIVEN, of('erin'));
    await storage.updateAppGrant('g-fixed', { scopesFixedAt: CALLED });
    expect(await repair()).toMatchObject({ ran: true, apps: [], undecided: [] });
    expect(await grantScopes('g-uses')).toEqual(['ext:invoke', ...GIVEN]);
    for (const id of ['g-new', 'g-hand', 'g-fixed']) expect(await grantScopes(id), id).toEqual(GIVEN);
    for (const f of ['board.html', 'radio.html']) expect(await words(f), f).toEqual(['provenance:write', 'storage:read']);
    expect(await incident()).toEqual([]);
  });

  it('leaves the list of an app that asked for ext:invoke in an earlier version, or whose versions are not all stored', async () => {
    await app('asked.html', 'ext:invoke', CALLS_READER);
    await app('asked.html', 'memory:read', CALLS_READER, { versionNumber: 2 });
    await app('pruned.html', 'memory:read', CALLS_READER);
    await app('pruned.html', 'memory:read', CALLS_READER, { versionNumber: 3 });
    await stepRan(['asked.html', 'pruned.html']);
    for (const f of ['asked', 'pruned']) await grant(`g-${f}`, `${f}.html`, GIVEN, of('bob'));
    await repair();
    for (const f of ['asked', 'pruned']) {
      expect(await grantScopes(`g-${f}`), f).toEqual(['memory:read']);
      expect(await words(`${f}.html`), f).toEqual(['provenance:write', 'storage:read']);
    }
  });

  it('leaves a sign-in its person may have approved to the operator, who decides it with one answer', async () => {
    await app('clock.html', 'memory:read', CALLS_READER);
    await stepRan(['clock.html']);
    for (const owner of ['bob', 'dave']) {
      await grant(`g-${owner}`, 'clock.html', GIVEN, of(owner, { lastUsedAt: LATER }));
      await row({ ts: LATER, ownerGhii: `${owner}@${NODE}`, actorGaii: `${owner}@${NODE}`, actorKind: 'owner', coordinate: 'POST /v1/app-grants/authorize-consent' });
    }
    expect((await repair()).undecided.map(u => u.grantId).sort()).toEqual(['g-bob', 'g-dave']);
    expect(await grantScopes('g-bob')).toEqual(GIVEN);
    expect(await words('clock.html')).toEqual(['provenance:write', 'storage:read']);
    const [open] = await incident();
    expect(open.status).toBe('open');
    const by = { principal: `alice@${NODE}`, kind: 'human' as const };
    expect(await decideIncidentCase(config, storage, { incidentId: open.id, name: 'g-bob', resolution: 'clear', by })).toMatchObject({ ok: true });
    expect(await decideIncidentCase(config, storage, { incidentId: open.id, name: 'g-dave', resolution: 'keep', by })).toMatchObject({ ok: true, data: { incident_status: 'resolved' } });
    expect(await grantScopes('g-bob')).toEqual(['memory:read']);
    expect(await grantScopes('g-dave')).toEqual(GIVEN);
  });

  it('does nothing on a node whose step asked for ext:invoke, and waits on one that never finished the step', async () => {
    expect((await repair()).ran).toBe(false);
    await app('clock.html', 'memory:read', CALLS_READER);
    await stepRan(['clock.html'], { holding: 'ext:invoke' });
    await grant('g-bob', 'clock.html', GIVEN);
    expect(await repair()).toMatchObject({ ran: true, apps: [], undecided: [] });
    expect(await grantScopes('g-bob')).toEqual(GIVEN);
  });
});
