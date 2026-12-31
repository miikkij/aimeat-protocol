/**
 * @file test/unit/ai-functions/caller-words-keep.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI functions of the once-only step services/scope-keep/caller-scope-keep.ts: a function
 *   whose body is an extension action that reads files or publishes data packages keeps working when that
 *   action begins to ask its caller for storage:read, storage:write and memory:write
 *   (services/ai-functions/caller-words-keep.ts). SQLite always and PostgreSQL when DATABASE_URL is set.
 *
 *   IN THE OWNER'S NAME the words go on the function's stored versions: also on a kept older one, and on a
 *   function that needs them for a function it calls. The definition stays as it was. A word the owner took
 *   from the writing agent is not given back, one it takes later is gone, and a later version gets nothing.
 *   AS ITS CALLER the agent, ecosystem app or access token recorded as having run it gets the words.
 * @usage cd aimeat && AIMEAT_UNIT_PG_FRESH=1 pnpm exec vitest run test/unit/ai-functions/caller-words-keep.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../../src/storage/interface.js';
import type { UsageCallRecord } from '../../../src/storage/types/usage.js';
import { loadConfig, type AimeatConfig } from '../../../src/config.js';
import { setThisNodeId } from '../../../src/utils/gaii.js';
import { readAccountEvents } from '../../../src/services/account/events.js';
import { aiCallerOfPrincipal } from '../../../src/services/ai/caller-context.js';
import { registerExtensionBodyRunner } from '../../../src/services/ai-functions/body-extension-hook.js';
import { definitionHash } from '../../../src/services/ai-functions/internal/cache.js';
import type { AiFunctionDefinition, AiFunctionRecord } from '../../../src/services/ai-functions-record/definition.js';
import { functionDetailFor } from '../../../src/services/ai-functions/ops.js';
import { runAiFunction } from '../../../src/services/ai-functions/run.js';
import { functionRecords, rowFor, upsertRow } from '../../../src/services/ai-functions-record/store.js';
import { recordRun, TRACE_MAX } from '../../../src/services/ai-functions/internal/trace.js';
import { keepExtensionCallersOnce, EXTENSION_CALLER_KEEP_KEY, type CallerKeepResult } from '../../../src/services/scope-keep/caller-scope-keep.js';
import { listSecurityIncidents } from '../../../src/services/security-incident.js';
import { serviceRecords } from '../../../src/services/service-records.js';
import { twoProviders } from '../erasure-test-kit.js';
import { requirePostgresWhenAsked } from '../postgres-arm.js';
import { defOf, refusalOf, sessionOf } from './function-node.js';

requirePostgresWhenAsked('ai-functions-caller-words-keep');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const READ_SCRIPT = 'export default async function(ctx, input){ const f = await ctx.files.read(input.ref); return { found: !!f }; }';
const PUBLISH_SCRIPT = 'export default async function(ctx, input){ return ctx.datapackage.publish({ name: input.name, resources: [] }); }';
const PLAIN_SCRIPT = 'export default async function(ctx, input){ return { upper: String(input.text) }; }';
const PUBLISH_WORDS = ['memory:write', 'storage:write'];

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();
/** When the principals and the functions were made, when they ran, and when the step's cutoff is. */
const LONG_AGO = '2020-01-05T08:00:00.000Z';
const MADE = daysAgo(40);
const RAN = daysAgo(3);
const BEFORE = daysAgo(1);
const AFTER = daysAgo(0.5);

describe.each(names)('AI functions whose action began to ask its caller for words, %s', (backend) => {
  const t = randomUUID().slice(0, 8);
  const NODE = `fnkeep-${t}`;
  const alice = `alice${t}`, bob = `bob${t}`;
  const ALICE = `${alice}@${NODE}`, BOB = `${bob}@${NODE}`;
  const ext = `tools-${t}`;
  let storage: Storage;
  let config: AimeatConfig;
  let result: CallerKeepResult;
  /** The words each run of an extension body got, newest last: undefined for a run as its caller. */
  const ran: Array<string[] | undefined> = [];
  const before = new Map<string, string>();

  const gaii = (name: string) => `${name}#${ALICE}`;
  const geai = (app: string) => `eco:${app}#${ALICE}`;
  const body = (action: string) => ({ kind: 'extension', extension: ext, action });
  const asOwner = (...ownerScopes: string[]) => ({ allowed: ['owner'], default: 'owner', ownerScopes });
  const ref = (name: string) => `aifn:${alice}/${name}`;

  async function plant(def: AiFunctionDefinition, opts: { by?: string; at?: string } = {}): Promise<void> {
    const at = opts.at ?? MADE;
    const old = await functionRecords(storage).get(ALICE, def.name);
    await functionRecords(storage).put(ALICE, def.name, {
      spec: 'aimeat.ai-function/v1', name: def.name, ownerGhii: ALICE, current: def.version, createdAt: old?.createdAt ?? at, updatedAt: at,
      versions: [{ version: def.version, def, publishedAt: at, publishedBy: opts.by ?? ALICE }, ...(old?.versions ?? [])],
    });
    await upsertRow(storage, rowFor(alice, ALICE, def, { visibility: 'public', status: 'active', now: at }));
  }
  const record = async (name: string): Promise<AiFunctionRecord> => (await functionRecords(storage).get(ALICE, name))!;
  async function agent(name: string, scopes: string[], createdAt = MADE): Promise<string> {
    await storage.createAgent({
      name, owner: alice, gaii: gaii(name), publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
      defaultScopes: scopes, createdAt, lastSeen: createdAt,
    } as never);
    return gaii(name);
  }
  const scopesOf = async (name: string) => (await storage.getAgent(gaii(name)))!.defaultScopes!.slice().sort();
  const traced = (name: string, caller: string, over: Record<string, unknown> = {}) => recordRun(storage, ALICE, name, {
    at: RAN, caller, payer: 'caller', version: '1.0.0', body: 'extension', place: 'node', fields: [], costUsd: 0, ...over,
  });
  async function used(actor: string, surface: 'http' | 'mcp', target: string, over: Partial<UsageCallRecord> = {}): Promise<void> {
    await storage.appendUsageCall([{
      id: randomUUID(), ts: RAN, ownerGhii: ALICE, actorGaii: actor, actorKind: 'agent', surface,
      coordinate: surface === 'http' ? 'POST /v1/capabilities/:id/invoke' : 'aimeat_capabilities_invoke',
      appId: '', counterpartyGhii: '', outcome: 'ok', reason: '', durationMs: 0, answerChars: 0, chargedUnits: 0, unit: '', currency: '',
      entitlementId: '', runId: '', meta: surface === 'http' ? { target } : {}, ...over,
    }]);
  }

  /** The words the function's action gets when `principal` runs it, sorted, or the refusal's code. */
  async function wordsAtRun(name: string, principal = ALICE, version?: string): Promise<string[] | string> {
    ran.length = 0;
    const out = await refusalOf(runAiFunction({ storage, config },
      { session: sessionOf(principal), ai: aiCallerOfPrincipal(principal), aiAllowed: true }, await record(name), { text: 'x' }, version ? { version } : {}));
    return out.code === 'RAN' ? [...(ran.at(-1) ?? ['as its caller'])].sort() : out.code;
  }

  beforeAll(async () => {
    setThisNodeId(null);
    storage = storageOf(backend) as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
    registerExtensionBodyRunner(async (_deps, who) => { ran.push(who.narrow); return { output: { upper: 'X' } }; });
    for (const name of [alice, bob]) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: LONG_AGO } as never);
    await storage.createExtension({
      name: ext, version: '1.0.0', description: 'd', author: alice, status: 'active', active: true, requiredApis: [], limits: {}, federation: {}, config: {},
      actions: Object.entries({ fetch: READ_SCRIPT, release: PUBLISH_SCRIPT, plain: PLAIN_SCRIPT })
        .map(([id, scriptContent]) => ({ id, method: 'POST', path: `/${id}`, inputSchema: {}, outputSchema: {}, scriptContent })),
      installedBy: alice, installedByPrincipal: alice, installedAt: LONG_AGO,
    } as never);
    // The first REST call the node recorded, so the principals below are from after the records began.
    await used(`someone#${BOB}`, 'http', 'x', { ts: LONG_AGO, ownerGhii: BOB, coordinate: 'POST /v1/memory' });

    // In the owner's name.
    await plant(defOf({ name: 'mine', body: body('release'), runAs: asOwner('memory:read') }));
    await plant(defOf({ name: 'holds', body: body('release'), runAs: asOwner(...PUBLISH_WORDS) }));
    await plant(defOf({ name: 'reads', body: body('fetch'), runAs: asOwner('memory:read') }));
    await plant(defOf({ name: 'harmless', body: body('plain'), runAs: asOwner('memory:read') }));
    await plant(defOf({ name: 'twice', body: body('release'), runAs: asOwner('memory:read') }));
    await plant(defOf({ name: 'twice', version: '1.1.0', body: body('release'), runAs: asOwner('memory:read', 'memory:write') }));
    await plant(defOf({ name: 'renewed', body: body('release'), runAs: asOwner('memory:read') }));
    await plant(defOf({ name: 'renewed', version: '1.1.0', body: body('release'), runAs: asOwner('memory:read') }), { at: AFTER });
    await plant(defOf({ name: 'later', body: body('release'), runAs: asOwner('memory:read') }), { at: AFTER });
    // Its action runs `plain`, and the function it calls publishes as its caller.
    await plant(defOf({ name: 'inner', body: body('release') }));
    await plant(defOf({ name: 'outer', body: body('plain'), runAs: asOwner('memory:read'), calls: [{ function: ref('inner'), version: '1.0.0' }] }));
    // Written by agents: one that never held the words, one that does, one whose owner took them away, one that is gone.
    const poor = await agent('poor', ['ai:use', 'memory:read']);
    const rich = await agent('rich', ['ai:use', 'memory:read', ...PUBLISH_WORDS]);
    const cut = await agent('cut', ['ai:use', 'memory:read']);
    await plant(defOf({ name: 'bypoor', body: body('release'), runAs: asOwner('memory:read') }), { by: poor });
    await plant(defOf({ name: 'byrich', body: body('release'), runAs: asOwner('memory:read') }), { by: rich });
    await plant(defOf({ name: 'bycut', body: body('release'), runAs: asOwner('memory:read', ...PUBLISH_WORDS) }), { by: cut });
    await plant(defOf({ name: 'bygone', body: body('release'), runAs: asOwner('memory:read') }), { by: gaii('gone') });

    // As its caller.
    await plant(defOf({ name: 'shared', body: body('release') }));
    await plant(defOf({ name: 'lookup', body: body('fetch') }));
    await plant(defOf({ name: 'shout', body: body('plain') }));
    await plant(defOf({ name: 'busy', body: body('release') }));
    await traced('shared', await agent('runner', ['ai:use']));
    await traced('inner', await agent('chained', ['ai:use']));
    await traced('shared', await agent('stopped', ['ai:use']), { held: true });
    await traced('shout', await agent('shouter', ['ai:use']));
    await traced('lookup', await agent('finder', ['ai:use']));
    await traced('shared', await agent('newer', ['ai:use'], AFTER));
    await traced('mine', await agent('starter', ['ai:use']));
    await agent('silent', ['ai:use']);
    await used(await agent('overrest', ['ai:use']), 'http', ref('shared'));
    await used(await agent('refused', ['ai:use']), 'http', ref('shared'), { outcome: 'error' });
    await used(await agent('elsewhere', ['ai:use']), 'http', ref('shout'));
    // Over MCP the usage record has no function name: a call from before the oldest run its trace still has counts.
    const run = { at: daysAgo(2), caller: ALICE, payer: 'caller', version: '1.0.0', body: 'extension', place: 'node', fields: [], costUsd: 0 };
    await serviceRecords(storage, 'aifn-trace.').put(ALICE, 'busy', { runs: Array.from({ length: TRACE_MAX }, () => run) });
    await used(await agent('overmcp', ['ai:use']), 'mcp', '', { ts: RAN });
    await used(await agent('mcpnow', ['ai:use']), 'mcp', '', { ts: daysAgo(1.5) });
    await storage.createEcosystemApp({
      app: 'radio', owner: alice, geai: geai('radio'), publicKey: 'pk', scopes: ['ai:use'], status: 'active', morselBalance: 0, createdAt: MADE, updatedAt: MADE, lastSeen: MADE,
    } as never);
    await traced('lookup', geai('radio'));
    await storage.createPat({
      id: `script-${t}`, tokenHash: `script-${t}`, label: 'script', owner: alice, scopes: ['ai:use'], grantOwner: false, grantOperator: false, readOwnerData: false,
      gaii: gaii('pat-script'), createdAt: MADE, expiresAt: null, lastUsedAt: null, revoked: false,
    } as never);
    await traced('shared', gaii('pat-script'));

    for (const { value } of await functionRecords(storage).list(ALICE)) before.set(value.name, JSON.stringify(value));
    result = await keepExtensionCallersOnce(storage, config, { existedBefore: BEFORE });
  }, 120_000);

  it('gives a function in its owner\'s name the words its action asks, beside the ones it has', async () => {
    expect(result.ran).toBe(true);
    expect(await wordsAtRun('mine')).toEqual(['memory:read', ...PUBLISH_WORDS]);
    // Whoever may reach it: the words are the function's.
    expect(await wordsAtRun('mine', BOB)).toEqual(['memory:read', ...PUBLISH_WORDS]);
    expect(await wordsAtRun('bypoor')).toEqual(['memory:read', ...PUBLISH_WORDS]);
    expect(await wordsAtRun('outer')).toEqual(['memory:read', ...PUBLISH_WORDS]);
  });

  it('gives them to every version a caller can pin, and changes no definition', async () => {
    expect(await wordsAtRun('twice')).toEqual(['memory:read', ...PUBLISH_WORDS]);
    expect(await wordsAtRun('twice', ALICE, '1.0.0')).toEqual(['memory:read', ...PUBLISH_WORDS]);
    expect(await wordsAtRun('twice', BOB, '1.0.0')).toEqual(['memory:read', ...PUBLISH_WORDS]);
    for (const [name, text] of before) {
      const was = JSON.parse(text) as AiFunctionRecord;
      const now = await record(name);
      expect(now.versions.map(v => definitionHash(v.def)), name).toEqual(was.versions.map(v => definitionHash(v.def)));
      expect({ ...now, versions: now.versions.map(({ version, publishedAt, publishedBy }) => ({ version, publishedAt, publishedBy })) }, name)
        .toEqual({ ...was, versions: was.versions.map(({ version, publishedAt, publishedBy }) => ({ version, publishedAt, publishedBy })) });
    }
  });

  it('gives nothing to a later version, a later function, and one whose action does not ask', async () => {
    expect(await wordsAtRun('later')).toEqual(['memory:read']);
    expect(await wordsAtRun('renewed')).toEqual(['memory:read']);
    // The owner's side keeps the version it pinned; for anybody else the current version's terms count.
    expect(await wordsAtRun('renewed', ALICE, '1.0.0')).toEqual(['memory:read', ...PUBLISH_WORDS]);
    expect(await wordsAtRun('renewed', BOB, '1.0.0')).toEqual(['memory:read']);
    for (const name of ['reads', 'harmless']) expect(await wordsAtRun(name), name).toEqual(['memory:read']);
    expect(await wordsAtRun('holds')).toEqual(PUBLISH_WORDS);
  });

  it('does not give back a word the owner took from the writing agent, before the step or after it', async () => {
    expect(await wordsAtRun('bycut')).toEqual(['memory:read']);
    expect(await wordsAtRun('bygone')).toBe('SCOPE_DENIED');
    expect(await wordsAtRun('byrich')).toEqual(['memory:read', ...PUBLISH_WORDS]);
    await storage.updateAgent(gaii('rich'), { defaultScopes: ['ai:use', 'memory:read', 'memory:write'] });
    expect(await wordsAtRun('byrich')).toEqual(['memory:read', 'memory:write']);
    await storage.updateAgent(gaii('rich'), { defaultScopes: ['ai:use', 'memory:read', ...PUBLISH_WORDS] });
  });

  it('gives an agent, an ecosystem app and a token the words of a function they ran as its caller', async () => {
    for (const name of ['runner', 'chained', 'overrest', 'overmcp']) expect(await scopesOf(name), name).toEqual(['ai:use', ...PUBLISH_WORDS]);
    expect((await storage.getPatById(`script-${t}`))!.scopes.slice().sort()).toEqual(['ai:use', ...PUBLISH_WORDS]);
    // Somebody else's program: it is asked the read word in its owner's own extension too.
    expect((await storage.getEcosystemApp(geai('radio')))!.scopes.slice().sort()).toEqual(['ai:use', 'storage:read']);
  });

  it('gives an agent without such a run nothing', async () => {
    for (const name of ['silent', 'stopped', 'shouter', 'finder', 'newer', 'starter', 'refused', 'elsewhere', 'mcpnow']) expect(await scopesOf(name), name).toEqual(['ai:use']);
  });

  it('tells the function\'s owner and the operator, shows the words to the owner alone, and runs once', async () => {
    const lines = (await readAccountEvents(storage, ALICE)).filter(e => e.subject === EXTENSION_CALLER_KEEP_KEY && e.data?.what === 'function');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: 'scope_words_kept', link: '/v1/profile?tab=capabilities', data: { count: '6', words: 'memory:write, storage:write' } });
    expect(lines[0].data?.names.split(', ').sort()).toEqual(['bypoor', 'byrich', 'mine', 'outer', 'renewed', 'twice']);
    const { items } = await listSecurityIncidents(storage, config);
    expect(items.some(i => i.type === 'scope_words_kept' && i.detail?.includes(`${ref('mine')} (memory:write, storage:write)`))).toBe(true);

    const cap = (await storage.getCapability(ref('mine')))!;
    const versions = async (ownersSide: boolean) => ((await functionDetailFor(storage, cap, ownersSide, ownersSide ? ALICE : BOB)) as { versions: Array<Record<string, unknown>> }).versions;
    expect((await versions(true))[0].kept_words).toEqual(PUBLISH_WORDS);
    expect((await versions(false))[0]).not.toHaveProperty('kept_words');

    expect((await keepExtensionCallersOnce(storage, config)).ran).toBe(false);
    expect(await wordsAtRun('later')).toEqual(['memory:read']);
  });
});
