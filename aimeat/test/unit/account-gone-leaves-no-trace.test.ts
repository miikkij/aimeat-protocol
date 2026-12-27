/**
 * @file test/unit/account-gone-leaves-no-trace.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A write that stops because an account was erased leaves nothing under the name, which the
 *   next person can take: no AI provenance of a refused publish, no erased seller in the buyer's ledger, no
 *   reserved install place, no event and no answer that says an extension or a cortex is installed. The
 *   buyer's pacing still comes back, once. And every MCP tool that stops for it names ACCOUNT_GONE.
 * @usage cd aimeat && pnpm exec vitest run test/unit/account-gone-leaves-no-trace.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/account-gone-leaves-no-trace.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 60).
 */
import { describe, it, expect, beforeEach, onTestFinished, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, now, NODE, type TestStorage } from './erasure-test-kit.js';

const signing = vi.hoisted(() => ({ during: async (): Promise<unknown> => undefined }));
vi.mock('../../src/auth/keypair.js', async original => ({
  ...(await original<object>()),
  sign: async () => { await signing.during(); return 'signature'; },
}));

import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { errorHandler } from '../../src/middleware/fallback-handlers.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { publishApp } from '../../src/services/app/publish.js';
import { buildExtensionRecordFromManifest } from '../../src/services/extension/manifest.js';
import { writeExtensionRecord } from '../../src/services/extension/lifecycle.js';
import { cortexInstallRefusal, releaseInstallReservation } from '../../src/services/quota/install-quotas.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { appStoreRouter } from '../../src/routes/app-store.js';
import { registerAppsTools } from '../../src/mcp/apps.js';
import { registerAppForkTool } from '../../src/mcp/apps-fork.js';
import { registerCapabilitiesTools } from '../../src/mcp/capabilities.js';
import { registerCompanyTools } from '../../src/mcp/companies.js';
import { registerOrganismNameInviteTools } from '../../src/mcp/organisms-name-invites.js';
import { withCaughtError, withToolFault } from '../../src/mcp/tool-fault.js';
import { installCortex } from '../../src/services/cortex/lifecycle.js';
import { upsertCortex } from '../../src/services/cortex/upsert.js';
import { restoreAppsBackup, type ParsedAppsBackup } from '../../src/services/apps-backup/import.js';
import { registerSellableResolver } from '../../src/commerce/sellable-resolvers.js';
import { createSession, completeSession } from '../../src/commerce/session-service.js';

requirePostgresWhenAsked('account-gone-leaves-no-trace');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = {
  ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', encryptionKey: 'ab'.repeat(32), contentAccess: 'open',
  capabilityPublishing: 'open', marketplaceEnabled: true, extensionMaxInstalled: 10_000, maxExtensionsPerOwner: 1,
} as unknown as AimeatConfig;
const HTML = '<!doctype html><html><head><title>Notes</title></head><body><h1>Notes</h1></body></html>';
const ghiiOf = (name: string) => `${name}@${NODE}`;
const appRow = (s: TestStorage, owner: string, filename: string, extra: object = {}) => s.createApp({
  ownerGaii: ghiiOf(owner), ownerName: owner, filename, versionNumber: 1, forkable: true,
  manifest: { name: 'Notes', description: 'Notes for a team', version: '1.0.0', category: 'utility', tags: [], authorDisplay: owner, usesCortex: [], ...extra },
  mimeType: 'text/html', size: HTML.length, data: Buffer.from(HTML), createdAt: now(),
} as never);
/** Dave takes the free name. */
async function daveTakes(s: TestStorage, name: string): Promise<void> {
  const at = now();
  await s.createOwner({ name, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: ghiiOf(name), username: name, nodeId: NODE, ownerName: name, displayName: 'Dave', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
}
function hold(...args: Parameters<typeof holdFirst<TestStorage>>): ReturnType<typeof holdFirst> {
  const held = holdFirst(...args);
  onTestFinished(() => { held.release(); held.restore(); });
  return held;
}
const codeOf = async (work: Promise<unknown>): Promise<unknown> => {
  try {
    const a = await work as { ok?: boolean; code?: string; refusal?: { code: string } } | undefined;
    return a?.refusal?.code ?? a?.code ?? 'stored';
  } catch (e) { return (e as { code?: string }).code ?? String(e); }
};
/** An install of a small extension by `owner`'s agent. */
async function install(s: TestStorage, owner: string, name: string): Promise<unknown> {
  const manifest = ['extension: "1.0"', 'metadata:', `  name: "${name}"`, '  version: "1.0.0"', '  description: "A clock"', '  author: "alice"', 'required_apis:', '  - memory',
    'actions:', '  - id: hello', '    method: POST', `    path: "/v1/ext/${name}/hello"`, '    script: "actions/hello.js"',
    'limits:', '  memory_mb: 16', '  timeout_ms: 2000', '  max_api_calls: 10', 'federation:', '  advertise: false'].join('\n');
  const built = buildExtensionRecordFromManifest(manifest, { 'actions/hello.js': 'export default async function() { return { ok: true }; }' }, config, owner, now());
  if (!built.ok) throw new Error(built.message);
  return writeExtensionRecord({ storage: s, config }, built.record, { existing: null, ownerName: owner, actor: `star#${ghiiOf(owner)}`, isOperator: false });
}

const cortexManifest = (name: string, owner: string) => ['apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', `  name: ${name}`, `  namespace: ${owner}`,
  'spec:', '  version: 1.0.0', '  components:', '    - type: lib', '      name: demo', '      filename: demo.js', '      exports: [demo]'].join('\n');
const LIBS = { 'demo.js': 'window.demo = 1;' };
const cortexCaller = (owner: string) => ({ ownerName: owner, gaii: ghiiOf(owner), identity: ghiiOf(owner), isOperator: false });
/** The ways a cortex is stored under a new name, and how many held writes each one makes. */
const CORTEX_INSTALLS: Array<[string, number, (s: TestStorage, owner: string, name: string) => Promise<unknown>]> = [
  ['an install', 3, (s, owner, name) => installCortex({ storage: s, config }, cortexCaller(owner), { manifest: cortexManifest(name, owner), libs: LIBS })],
  ['an install in place', 3, (s, owner, name) => upsertCortex({ storage: s, config }, cortexCaller(owner), { name, manifest: cortexManifest(name, owner), libs: LIBS })],
  ['a restore from a backup', 1, (s, owner, name) => restoreAppsBackup(s, {
    owner, ownerGhii: ghiiOf(owner), config, selections: [], extensions: [{ name }],
    parsed: { source: { nodeId: NODE, owner }, exportedAt: now(), apps: [],
      extensions: [{ record: { name, manifest: cortexManifest(name, owner) }, libs: new Map(Object.entries(LIBS)) }] } as unknown as ParsedAppsBackup,
  })],
];
const cortexPlaces = async (s: TestStorage): Promise<string[]> => Object.keys((await s.getMemory('install-ceilings', 'cortexes'))?.value as object ?? {});

/** What a delivery does before it fails. */
let delivering: () => Promise<void> = async () => undefined;
registerSellableResolver({
  kind: 'gone-thing',
  async resolve(_s, _c, ref) {
    const owner = String(ref.offer_id);
    return {
      kind: 'gone-thing', agentGaii: ghiiOf(owner), agentName: owner, offerId: owner, title: 'A thing', sellerOwner: owner, sellerGhii: ghiiOf(owner),
      unitPrice: 0, tollMorsels: 20, async fulfill() { await delivering(); throw new Error('The service did not answer.'); },
    };
  },
});
/** Bob's ledger after his pacing of 20 came back: it names nobody erased, and the refund pairs with its charge. */
async function givenBackOnce(s: TestStorage, seller: string, buyerGhii: string): Promise<void> {
  const rows = await s.getTransactions(buyerGhii, 20);
  expect(JSON.stringify(rows)).not.toContain(seller);
  const refunds = rows.filter(r => r.type === 'pacing_refund');
  expect(refunds).toHaveLength(1);
  const [refund] = refunds;
  expect(refund!.counterpartyGaii).toMatch(/^erased:/);
  const paid = rows.filter(r => r.trackingCode === refund!.trackingCode && r.type !== 'pacing_refund');
  expect(paid.map(r => r.type).sort()).toEqual(['pacing_burn', 'pacing_charge']);
  expect(paid.reduce((n, r) => n + r.amount, 0)).toBe(-20);
  // The seller's share went with the erased account; the rest (the burned part and the node's share) comes back.
  expect(refund!.amount).toBeGreaterThan(0);
  expect((await s.getGHII(buyerGhii))!.morselBalance).toBe(100 - 20 + refund!.amount);
  // Whoever has the name now pays nothing for it, and has no line of it.
  expect((await s.getGHII(ghiiOf(seller)))!.morselBalance).toBe(100);
  expect((await s.getTransactions(ghiiOf(seller), 20)).filter(r => r.trackingCode === refund!.trackingCode)).toEqual([]);
}

describe.each(names)('a write that stops because its account was erased: %s', which => {
  beforeEach(() => { setThisNodeId(NODE); signing.during = async () => undefined; });

  it('a refused publish leaves no AI provenance to the next holder of the name', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const held = hold(s, 'getLatestVersionNumber', 'after');
    const sending = codeOf(publishApp(s, config, {
      ownerName: p.alice, ownerGhii: p.aliceGhii, callerGaii: p.star, filename: 'notes.html', data: Buffer.from(HTML), mimeType: 'text/html',
      requested: { name: 'Notes', description: 'Notes for a team' }, source: 'inline', accessCode: { mode: 'carry' },
    } as never));
    await held.began;
    await eraseOwner(s, NODE, p.alice, config);
    await daveTakes(s, p.alice);
    held.release();
    expect(await sending).toBe('ACCOUNT_GONE');
    const listed = await s.listAiProvenance({ ownerGhii: p.aliceGhii, limit: 10, offset: 0 } as never);
    expect(listed.items.map(r => r.principal)).toEqual([]);
  }, 60_000);

  it('a purchase that ends because the seller was erased does not name the seller in the buyer\'s ledger', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await appRow(s, p.alice, 'notes.html', { tollMorsels: 20 });
    await s.creditBalance(p.bobGhii, 100);
    const key = vi.spyOn(s, 'getNodeKey').mockResolvedValue({ publicKey: 'pk', privateKey: 'sk' });
    signing.during = async () => {
      await eraseOwner(s, NODE, p.alice, config);
      await daveTakes(s, p.alice);
      await s.creditBalance(p.aliceGhii, 100);
    };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { auth: unknown }).auth = { sub: p.bob, owner: p.bob, roles: ['owner'], scopes: [] }; next(); });
    app.use(appStoreRouter(config, s), errorHandler(NODE));
    const server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/app-store/purchase`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ app_filename: 'notes.html', app_owner: p.alice }),
      });
      expect(res.status).toBe(410);
    } finally { key.mockRestore(); server.closeAllConnections(); await new Promise(r => server.close(r)); }
    await givenBackOnce(s, p.alice, p.bobGhii);
  }, 60_000);

  it('a checkout that ends because the seller was erased does not name the seller in the buyer\'s ledger', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await s.creditBalance(p.bobGhii, 100);
    delivering = async () => {
      await eraseOwner(s, NODE, p.alice, config);
      await daveTakes(s, p.alice);
      await s.creditBalance(p.aliceGhii, 100);
    };
    const session = await createSession(s, config, { buyerOwner: p.bob, buyerIdentity: p.bobGhii, currency: 'EUR', items: [{ kind: 'gone-thing', offer_id: p.alice }] });
    await expect(completeSession(s, config, session, undefined, undefined)).rejects.toThrow();
    await givenBackOnce(s, p.alice, p.bobGhii);
  }, 60_000);

  it('a checkout whose delivery fails with both accounts here gives the whole pacing back, as before', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await s.creditBalance(p.bobGhii, 100);
    delivering = async () => undefined;
    await s.creditBalance(p.aliceGhii, 5);
    const session = await createSession(s, config, { buyerOwner: p.bob, buyerIdentity: p.bobGhii, currency: 'EUR', items: [{ kind: 'gone-thing', offer_id: p.alice }] });
    await expect(completeSession(s, config, session, undefined, undefined)).rejects.toThrow();
    expect((await s.getGHII(p.bobGhii))!.morselBalance).toBe(100);
    expect((await s.getGHII(p.aliceGhii))!.morselBalance).toBe(5);
    expect((await s.getTransactions(p.bobGhii, 20)).filter(r => r.type === 'pacing_refund').map(r => [r.amount, r.counterpartyGaii])).toEqual([[20, p.aliceGhii]]);
  }, 60_000);

  it('a refused install keeps no place that counts for the next holder of the name', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const held = hold(s, 'listExtensions', 'after');
    const sending = codeOf(install(s, p.alice, `clock-${p.alice}`));
    await held.began;
    await eraseOwner(s, NODE, p.alice, config);
    await daveTakes(s, p.alice);
    held.release();
    expect(await sending).toBe('ACCOUNT_GONE');
    onTestFinished(async () => { for (const n of ['clock', 'other']) await releaseInstallReservation(s, 'extension', n + '-' + p.alice); });
    // The node lets an account have one extension here, and Dave has none.
    expect(await s.listExtensions({ installedBy: p.alice })).toEqual([]);
    expect(await codeOf(install(s, p.alice, `other-${p.alice}`))).toBe('stored');
  }, 60_000);

  it('an install whose account is gone at its second write is not answered as installed and tells the next holder nothing', async () => {
    const s = storageOf(which);
    const p = await people(s);
    let writes = 0;
    const held = hold(s, 'withAccounts', 'before', () => ++writes === 2);
    const sending = codeOf(install(s, p.alice, `clock-${p.alice}`));
    await held.began;
    await eraseOwner(s, NODE, p.alice, config);
    await daveTakes(s, p.alice);
    held.release();
    const answer = await sending;
    await new Promise(r => setTimeout(r, 200));
    const feed = (await s.listAccountEvents({ ownerGhii: p.aliceGhii, limit: 10 } as never)).map(e => e.kind);
    expect({ answer, installed: (await s.listExtensions({ installedBy: p.alice })).length, feed }).toEqual({ answer: 'ACCOUNT_GONE', installed: 0, feed: [] });
    // The first write was stored, and the erasure took it: the name is free and holds no place.
    expect(await s.getExtension(`clock-${p.alice}`)).toBeNull();
    expect(await s.getComponentVersion('extension', `clock-${p.alice}`, '1.0.0')).toBeNull();
    expect(Object.keys((await s.getMemory('install-ceilings', 'extensions'))?.value as object ?? {})).not.toContain(`clock-${p.alice}`);
  }, 60_000);

  describe.each(CORTEX_INSTALLS)('%s of a cortex', (_what, held, send) => {
    it.each(Array.from({ length: held }, (_, i) => i + 1))('whose account is gone at held write %i answers ACCOUNT_GONE and leaves nothing', async nth => {
      const s = storageOf(which);
      const p = await people(s);
      const name = `cx-${p.alice}`;
      let writes = 0;
      const waiting = hold(s, 'withAccounts', 'before', () => ++writes === nth);
      const sending = codeOf(send(s, p.alice, name));
      await waiting.began;
      expect(await cortexPlaces(s)).toContain(name);
      await eraseOwner(s, NODE, p.alice, config);
      await daveTakes(s, p.alice);
      // The erasure frees the places it finds. This install reserves its own again, as one that asks for it after does.
      await cortexInstallRefusal({ storage: s, config }, true, { owner: p.alice, isOperator: false }, { reserve: name });
      waiting.release();
      expect(await sending).toBe('ACCOUNT_GONE');
      expect(await cortexPlaces(s)).not.toContain(name);
      expect(await s.getCortexExtension(name)).toBeNull();
      expect(await s.getCortexLibFile(name, 'demo.js')).toBeNull();
      expect(await s.getComponentVersion('cortex', name, '1.0.0')).toBeNull();
      // Dave installs under the same name at once.
      expect(await codeOf(send(s, p.alice, name))).toBe('stored');
      expect(await s.getCortexLibFile(name, 'demo.js')).toBe(LIBS['demo.js']);
    }, 60_000);
  });

  describe('the code an agent reads', () => {
    type Tool = (input: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>;
    const tools = (s: TestStorage, gaii: string): Map<string, Tool> => {
      const out = new Map<string, Tool>();
      const register = withToolFault(((name: string, _d: unknown, h: Tool) => { out.set(name, h); }) as never, { storage: s, config, principal: () => gaii });
      const mcp = { registerTool: register, registerResource: () => undefined, registerPrompt: () => undefined } as never;
      const none = () => undefined;
      const caller = () => agentSessionCaller(gaii, '', ['*'], NODE, s);
      registerAppsTools(mcp, s, config, () => gaii, none, none, caller as never);
      registerAppForkTool(mcp, s, config, () => gaii, none, caller as never);
      registerCapabilitiesTools(mcp, s, config, () => gaii, none, none, () => undefined, ['*'], caller as never);
      registerCompanyTools(mcp, s, config, () => gaii, ['*'], caller as never);
      registerOrganismNameInviteTools(mcp, s, config, () => gaii.replace(/^.*#|@.*$/g, ''), gaii, none);
      return out;
    };
    const b64 = Buffer.from(HTML).toString('base64');
    it.each([
      ['aimeat_app_publish', 'getLatestVersionNumber', () => ({ filename: 'notes.html', content_base64: b64, mime_type: 'text/html', name: 'Notes', description: 'Notes for a team' })],
      ['aimeat_app_draft_save', 'getApp', () => ({ filename: 'notes.html', content_base64: b64, name: 'Notes' })],
      ['aimeat_app_fork', 'getLatestVersionNumber', (bob: string) => ({ owner: bob, filename: 'source.html', new_filename: 'notes.html' })],
      ['aimeat_capabilities_create', 'withAccounts', () => ({ name: 'Clock', summary: 'Tells the time', visibility: 'private', status: 'active', callable: true })],
      ['aimeat_company_create', 'withAccounts', (_bob: string, alice: string) => ({ name: `Works of ${alice}` })],
    ] as const)('%s names ACCOUNT_GONE, as its REST route does', async (tool, at, input) => {
      const s = storageOf(which);
      const p = await people(s);
      await appRow(s, p.bob, 'source.html');
      const run = tools(s, p.star).get(tool)!;
      const held = hold(s, at, at === 'withAccounts' ? 'before' : 'after');
      const answering = run(input(p.bob, p.alice));
      expect(await Promise.race([held.began.then(() => 'waiting'), answering])).toBe('waiting');
      await eraseOwner(s, NODE, p.alice, config);
      held.release();
      const answer = await answering;
      expect(answer.isError).toBe(true);
      expect(answer.content[0]!.text).toMatch(/^ACCOUNT_GONE: /);
    }, 60_000);

    it.each(['aimeat_organism_invite', 'aimeat_organism_member_add'])('%s names it when the invited person is erased', async tool => {
      const s = storageOf(which);
      const p = await people(s);
      const id = `org-${p.bob}`;
      await s.createOrganism({
        id, name: 'Club', description: 'x', type: 'project', interests: [], creatorGhii: p.bob, createdBy: p.bob, owners: [p.bob], admins: [],
        members: [p.bob], agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(),
      } as never);
      await s.createMembership({ id: `m-${p.bob}`, organismId: id, ghii: p.bob, role: 'creator', status: 'active', joinedAt: now() } as never);
      const run = tools(s, `star#${p.bobGhii}`).get(tool)!;
      const held = hold(s, 'withAccounts', 'before');
      const answering = run({ organism_id: id, invitee: p.alice, ghii: p.alice });
      expect(await Promise.race([held.began.then(() => 'waiting'), answering])).toBe('waiting');
      await eraseOwner(s, NODE, p.alice, config);
      held.release();
      expect((await answering).content[0]!.text).toMatch(/^ACCOUNT_GONE: /);
    }, 60_000);

    it('keeps the text a tool answers for an error without a code, and puts a code the text lacks before it', async () => {
      const answerOf = async (text: string, err: Error): Promise<string> => {
        let run: Tool | undefined;
        withToolFault(((_n: string, _d: unknown, h: Tool) => { run = h; }) as never, { storage: storageOf(which), config, principal: () => 'star#alice' })(
          'probe', {}, async () => withCaughtError({ content: [{ type: 'text', text }], isError: true }, err));
        return (await run!({})).content[0]!.text;
      };
      const taken = Object.assign(new Error('That name is taken.'), { status: 409, code: 'NAME_TAKEN' });
      expect(await answerOf('Failed to save: That name is taken.', new Error('That name is taken.'))).toBe('Failed to save: That name is taken.');
      expect(await answerOf('Failed to save: That name is taken.', taken)).toBe('NAME_TAKEN: Failed to save: That name is taken.');
      expect(await answerOf('Failed to save: NAME_TAKEN: That name is taken.', taken)).toBe('Failed to save: NAME_TAKEN: That name is taken.');
      expect(await answerOf('SAVE_ERROR: That name is taken.', taken)).toBe('NAME_TAKEN: That name is taken.');
    });
  });
});
