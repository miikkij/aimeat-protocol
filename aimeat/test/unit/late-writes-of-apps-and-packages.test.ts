/**
 * @file test/unit/late-writes-of-apps-and-packages.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The writes of apps, packages, capabilities and companies beside the erasure of the account
 *   they are for (security review portion 60). A row of the account names its owner, and a name is free
 *   again after an erasure, so a row stored after it belongs to whoever takes the name next. The writers
 *   are data. Each is stopped at a read after it started, alice's account is erased, with and without
 *   somebody else taking the name, and the write goes on: it answers ACCOUNT_GONE and stores nothing. Each
 *   is also stopped right before its insert while the erasure runs. The same writes with no erasure store
 *   their row. On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/late-writes-of-apps-and-packages.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeEach, onTestFinished, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, settledOrWaiting, now, NODE, type People, type TestStorage } from './erasure-test-kit.js';

/** What happens while a receipt is signed: between a purchase's pacing and the row of the purchase. */
const signing = vi.hoisted(() => ({ during: async (): Promise<unknown> => undefined }));
vi.mock('../../src/auth/keypair.js', async original => ({
  ...(await original<object>()),
  sign: async () => { await signing.during(); return 'signature'; },
}));
vi.mock('../../src/services/app-domains/internal/dns.js', async original => ({
  ...(await original<object>()),
  checkDns: async () => ({ checkedAt: new Date().toISOString(), txt: true, pointsHere: true, a: ['192.0.2.10'], aaaa: [], cname: null, foreign: [] }),
}));

import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { errorHandler } from '../../src/middleware/fallback-handlers.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { accountsNow } from '../../src/services/account/late-write.js';
import { publishApp } from '../../src/services/app/publish.js';
import { forkApp, stageAppDraft } from '../../src/services/app/lifecycle.js';
import { restoreAppsBackup, type ParsedAppsBackup } from '../../src/services/apps-backup/import.js';
import { addDomain } from '../../src/services/app-domains/service.js';
import { signUp } from '../../src/services/app-parties/service.js';
import { changeAppParties } from '../../src/services/app-parties/store.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { createCapability, recordCapabilityInvocation, updateCapability } from '../../src/services/capabilities/record.js';
import { readFunction } from '../../src/services/ai-functions-record/store.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { setCompanySmtp } from '../../src/services/company/company-smtp.js';
import { createGroup } from '../../src/services/packages/distribution/distribution-groups.js';
import { grantEntitlement } from '../../src/services/packages/sale/package-entitlements.js';
import { addPackageVersion, createPackageGroup } from '../../src/services/packages/compose/package-create.js';
import { importParsedPackage } from '../../src/services/packages/compose/package-import.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { registerComponent } from '../../src/services/component/registrar.js';
import { buildExtensionRecordFromManifest } from '../../src/services/extension/manifest.js';
import { writeExtensionRecord } from '../../src/services/extension/lifecycle.js';
import { seedBuiltinExtensions } from '../../src/services/extension/builtin-extension-seeder.js';
import { installCortex } from '../../src/services/cortex/lifecycle.js';
import { upsertCortex } from '../../src/services/cortex/upsert.js';
import { registerExtensionInstanceRoutes } from '../../src/routes/extensions/instances.js';
import { appStoreRouter } from '../../src/routes/app-store.js';
import { packagesRouter } from '../../src/routes/packages.js';
import { templatesRouter } from '../../src/routes/templates.js';
import type { PeerInfo } from '../../src/services/federation.js';

requirePostgresWhenAsked('late-writes-of-apps-and-packages');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = {
  ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', encryptionKey: 'ab'.repeat(32), contentAccess: 'open',
  appHost: 'apps.node.test', appOriginEnabled: true, appDomainsIpv4: ['192.0.2.10'], appDomainsPolicy: 'self', appDomainsTaskToken: 'x'.repeat(40),
  partySelfRegistration: 'on', capabilityPublishing: 'open', marketplaceEnabled: true, packageCreateRole: 'owner',
  extensionMaxInstalled: 10_000, cortexMaxInstalled: 10_000,
} as unknown as AimeatConfig;

const HTML = '<!doctype html><html><head><title>Notes</title></head><body><h1>Notes</h1></body></html>';
const ghiiOf = (name: string) => `${name}@${NODE}`;
const appRow = (s: TestStorage, owner: string, filename: string, extra: object = {}) => s.createApp({
  ownerGaii: ghiiOf(owner), ownerName: owner, filename, versionNumber: 1,
  manifest: { name: 'Notes', description: 'Notes for a team', version: '1.0.0', category: 'utility', tags: [], authorDisplay: owner, usesCortex: [], ...extra },
  mimeType: 'text/html', size: HTML.length, data: Buffer.from(HTML), createdAt: now(),
} as never);
const appsOf = async (s: TestStorage, owner: string) => some(await s.getApp(ghiiOf(owner), 'notes.html'));

const extensionParts = (name: string) => ({
  manifest: ['extension: "1.0"', 'metadata:', `  name: "${name}"`, '  version: "1.0.0"', '  description: "A clock"', '  author: "alice"', 'required_apis:', '  - memory',
    'actions:', '  - id: hello', '    method: POST', `    path: "/v1/ext/${name}/hello"`, '    script: "actions/hello.js"',
    'limits:', '  memory_mb: 16', '  timeout_ms: 2000', '  max_api_calls: 10', 'federation:', '  advertise: false'].join('\n'),
  scripts: { 'actions/hello.js': 'export default async function() { return { ok: true }; }' },
});
const cortexManifest = (name: string, owner: string) => ['apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', `  name: ${name}`, `  namespace: ${owner}`,
  'spec:', '  version: 1.0.0', '  components:', '    - type: lib', '      name: demo', '      filename: demo.js', '      exports: [demo]'].join('\n');
const LIBS = { 'demo.js': 'window.demo = 1;' };
const cortexCaller = (p: People) => ({ ownerName: p.alice, gaii: p.aliceGhii, identity: p.aliceGhii, isOperator: false });
/** Both the record of alice's cortex and the bytes under its name. */
const cortexesOf = async (s: TestStorage, p: People) => [
  ...(await s.listCortexExtensions({ installedBy: p.alice })), ...some(await s.getCortexLibFile(`cx-${p.alice}`, 'demo.js')),
];
const registered = (s: TestStorage, p: People, type: 'extension' | 'cortex' | 'app', registeredAs: string, content: string) => registerComponent(s, {
  config, componentId: registeredAs, type, registeredAs, label: 'Kit', content, owner: p.alice, ownerGaii: p.aliceGhii, packageName: 'kit', packageDescription: 'A kit',
});

const part = (id: string) => ({ id, type: 'csm', label: 'Core', dependencies: [], content: JSON.stringify({ fields: ['a'] }) });
const kit = (s: TestStorage, owner: string) => createPackageGroup({ storage: s, config }, { owner },
  { name: 'kit', components: [part('core')], visibility: 'public', status: 'published', category: 'utility', description: 'A kit' } as never);
const packagesOf = async (s: TestStorage, owner: string) => (await s.listPackages({ author: owner, limit: 10, offset: 0 } as never)).packages;
const groupsOf = (s: TestStorage, owner: string) => s.listDistributionGroups({ ownerKind: 'account', ownerRef: owner, limit: 10 });
const listingsOf = async (s: TestStorage, p: People) => some(await s.getListingByPackage(`kit::${p.alice}`)).filter(l => (l as { publishedBy: string }).publishedBy === p.alice);

const fn = (version: string) => ({
  name: 'rate-offer', version, title: 'Rate an offer', summary: 'Rates an offer', prompt: 'Rate this offer.',
  input: { type: 'object', properties: { q: { type: 'string' } } },
  output: { type: 'object', required: ['score'], properties: { score: { type: 'string' } } },
});
const writerOf = (p: People) => ({ gaii: p.aliceGhii, isOperator: false });
const capabilitiesOf = async (s: TestStorage, p: People) => [
  ...(await s.listCapabilitiesByOwner(p.aliceGhii)), ...some(await readFunction(s, p.aliceGhii, 'rate-offer')),
];
const companiesOf = (s: TestStorage, p: People) => s.listCompanies({ ownerGhii: p.aliceGhii } as never);

/** One request to the routes as the signed-in `name`. */
async function request(s: TestStorage, name: string, path: string, body: unknown): Promise<unknown> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { auth: unknown }).auth = { sub: name, owner: name, roles: ['owner'], scopes: [] }; next(); });
  const router = express.Router();
  registerExtensionInstanceRoutes(router, config, s);
  app.use(router, appStoreRouter(config, s), packagesRouter(config, s), templatesRouter(config, s), errorHandler(NODE));
  const server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const answer = await res.json() as { error?: { code?: string } };
    return res.ok ? answer : { status: res.status, code: answer.error?.code };
  } finally { server.closeAllConnections(); await new Promise(r => server.close(r)); }
}

interface Writer {
  /** The storage read, after the write started and before its insert, where the request waits. */
  waits: keyof TestStorage & string;
  /** Which call of `waits`, when the first one is a read that other work shares (default: the first). */
  on?: (args: unknown[]) => boolean;
  /** The storage method that makes the row. */
  stores: keyof TestStorage & string;
  /** What has to be there first; its answer is passed on. */
  before?: (s: TestStorage, p: People) => Promise<unknown>;
  send: (s: TestStorage, p: People, ref: string) => Promise<unknown>;
  /** What the write left for whoever has alice's name. */
  left: (s: TestStorage, p: People, ref: string) => Promise<unknown[]>;
  /** How many rows `left` finds when nobody is erased (default 1). */
  rows?: number;
  /** What it answers once the account is gone (default: the refusal). */
  gone?: 'nothing';
}
const some = (row: unknown): unknown[] => (row ? [row] : []);
/** A pacing for the store, and the balance that pays it. */
const purse = (s: TestStorage, name: string) => s.creditBalance(ghiiOf(name), 100);
/** A purchase through the route. The node has a key of its own here, so that the receipt is signed. */
async function buy(s: TestStorage, buyer: string, seller: string): Promise<unknown> {
  const key = vi.spyOn(s, 'getNodeKey').mockResolvedValue({ publicKey: 'pk', privateKey: 'sk' });
  try {
    return await request(s, buyer, '/v1/app-store/purchase', { app_filename: 'notes.html', app_owner: seller });
  } finally { key.mockRestore(); }
}
const ALL_PURCHASES = { limit: 10 } as never;

/** The read of the function's own record; the first read of the prefix is one that every reader shares. */
const ofFunction = (args: unknown[]) => String(args[1]).endsWith('rate-offer');

const WRITERS: Record<string, Writer> = {
  'a purchase in the app store': {
    waits: 'getStorageFile', stores: 'createAppPurchase',
    before: async (s, p) => { await appRow(s, p.bob, 'notes.html', { tollMorsels: 5 }); await purse(s, p.alice); },
    send: (s, p) => buy(s, p.alice, p.bob),
    left: (s, p) => s.listAppPurchasesByBuyer(p.aliceGhii, ALL_PURCHASES),
  },
  'a sale in the app store': {
    waits: 'getStorageFile', stores: 'createAppPurchase',
    before: async (s, p) => { await appRow(s, p.alice, 'notes.html', { tollMorsels: 5 }); await purse(s, p.bob); },
    send: (s, p) => buy(s, p.bob, p.alice),
    left: (s, p) => s.listAppPurchasesBySeller(p.aliceGhii, ALL_PURCHASES),
  },
  'a published app': {
    waits: 'getLatestVersionNumber', stores: 'createApp',
    send: (s, p) => publishApp(s, config, {
      ownerName: p.alice, ownerGhii: p.aliceGhii, callerGaii: p.aliceGhii, filename: 'notes.html', data: Buffer.from(HTML), mimeType: 'text/html',
      requested: { name: 'Notes', description: 'Notes for a team' }, source: 'inline', accessCode: { mode: 'carry' },
    } as never),
    left: (s, p) => appsOf(s, p.alice),
  },
  'an app draft': {
    waits: 'getApp', stores: 'saveAppDraft',
    send: (s, p) => stageAppDraft(s, config, { ownerName: p.alice, ownerGhii: p.aliceGhii, filename: 'notes.html', data: Buffer.from(HTML), requested: { name: 'Notes' } }),
    left: (s, p) => s.listAppDrafts(p.aliceGhii),
  },
  'a fork': {
    waits: 'getLatestVersionNumber', stores: 'createApp',
    before: (s, p) => appRow(s, p.bob, 'source.html'),
    send: async (s, p) => forkApp(s, config, {
      source: (await s.getApp(p.bobGhii, 'source.html'))!, callerOwner: p.alice, callerGhii: p.aliceGhii, callerGaii: p.aliceGhii, newFilename: 'notes.html', publishGate: null,
    }),
    left: (s, p) => appsOf(s, p.alice),
  },
  'an app from a backup': {
    waits: 'getLatestVersionNumber', stores: 'createApp',
    send: (s, p) => restoreAppsBackup(s, {
      owner: p.alice, ownerGhii: p.aliceGhii, config, selections: [{ filename: 'notes.html' }],
      parsed: {
        source: { nodeId: NODE, owner: p.alice }, exportedAt: now(), extensions: [],
        apps: [{ filename: 'notes.html', name: 'Notes', protected: false, versions: [{
          version: 1, mimeType: 'text/html', size: HTML.length, createdAt: now(), data: Buffer.from(HTML),
          manifest: { name: 'Notes', description: 'Notes', version: '1.0.0', category: 'utility', tags: [], authorDisplay: p.alice, usesCortex: [] },
        }] }],
      } as unknown as ParsedAppsBackup,
    }),
    left: (s, p) => appsOf(s, p.alice),
  },
  'a cortex from a backup': {
    waits: 'getCortexExtension', stores: 'createCortexExtension',
    send: (s, p) => restoreAppsBackup(s, {
      owner: p.alice, ownerGhii: p.aliceGhii, config, selections: [], extensions: [{ name: `cx-${p.alice}` }],
      parsed: {
        source: { nodeId: NODE, owner: p.alice }, exportedAt: now(), apps: [],
        extensions: [{ record: {
          name: `cx-${p.alice}`, namespace: p.alice, shortName: 'cx', apiVersion: 'v1', version: '1.0.0', description: 'A library', author: p.alice, tags: [], labels: {},
          status: 'inactive', visibility: 'private', installedAt: now(), installedBy: p.alice, manifest: cortexManifest(`cx-${p.alice}`, p.alice),
          components: [{ type: 'lib', name: 'demo', filename: 'demo.js', exports: ['demo'] }],
        }, libs: new Map(Object.entries(LIBS)) }],
      } as unknown as ParsedAppsBackup,
    }),
    left: cortexesOf, rows: 2,
  },
  'an app\'s own domain': {
    waits: 'getAppDomain', stores: 'insertAppDomainCapped',
    before: (s, p) => appRow(s, p.alice, 'notes.html'),
    send: (s, p) => addDomain({ storage: s, config }, { principal: p.aliceGhii, owner: p.alice, operator: false }, { filename: 'notes.html', domain: `${p.alice}.example.com` }),
    left: (s, p) => s.listAppDomainsOfOwner(p.aliceGhii),
  },
  'a person who signs up to an app': {
    waits: 'countAppParties', stores: 'insertAppPartyCapped',
    before: async (s, p) => {
      await appRow(s, p.alice, 'notes.html');
      await changeAppParties(s, p.aliceGhii, `${p.alice}/notes.html`, cur => ({ ...cur, registration: { state: 'open', role: 'member', updatedAt: now() } }));
    },
    send: (s, p) => signUp({ storage: s, config }, { owner: p.alice, filename: 'notes.html' }, { email: 'dave@example.org' }),
    left: (s, p) => s.listAppParties(`${p.alice}/notes.html`),
  },
  'a capability': {
    // Nothing else is read before this insert, so the request waits at the read of the account itself.
    waits: 'getGHII', stores: 'createCapability',
    send: (s, p) => createCapability({ storage: s, config }, writerOf(p), { name: 'Clock', summary: 'Tells the time', visibility: 'private', status: 'active', callable: true }),
    left: capabilitiesOf,
  },
  'an AI function': {
    waits: 'getMemory', on: ofFunction, stores: 'createCapability',
    send: (s, p) => createCapability({ storage: s, config }, writerOf(p), { function: fn('1.0.0') }),
    left: capabilitiesOf, rows: 2,
  },
  'a new version of an AI function': {
    waits: 'getMemory', on: ofFunction, stores: 'updateCapability',
    before: (s, p) => createCapability({ storage: s, config }, writerOf(p), { function: fn('1.0.0') }),
    send: (s, p) => updateCapability({ storage: s, config }, writerOf(p), `aifn:${p.alice}/rate-offer`, { function: fn('1.1.0') }),
    left: async (s, p) => (await capabilitiesOf(s, p)).filter(c => JSON.stringify(c).includes('1.1.0')), rows: 2,
  },
  'a line in the log of a capability': {
    waits: 'incrementCapabilityStats', stores: 'addCapabilityLog', gone: 'nothing',
    before: async (s, p) => {
      const made = await createCapability({ storage: s, config }, { gaii: p.bobGhii, isOperator: false }, { name: 'Clock', summary: 'Tells the time', status: 'active', callable: true });
      if (!made.ok) throw new Error(made.message);
      return made.value.id;
    },
    send: async (s, p, id) => {
      // The account is read before the call that the line is about, as the routes and the tool do.
      const accounts = await accountsNow(s, p.aliceGhii);
      await recordCapabilityInvocation({ storage: s }, (await s.getCapability(id))!, p.aliceGhii, { q: 'time' }, { ok: true, durationMs: 5 }, accounts);
    },
    left: (s, p) => s.listCapabilityLogsOfAccount(p.aliceGhii, { limit: 10, offset: 0 }),
  },
  'a company': {
    waits: 'getGHII', stores: 'createCompany',
    send: (s, p) => createCompany(s, p.aliceGhii, { name: `Works of ${p.alice}` } as never),
    left: companiesOf,
  },
  'the mail server of a company': {
    waits: 'getCompanySmtp', stores: 'setCompanySmtp',
    before: async (s, p) => (await createCompany(s, p.aliceGhii, { name: `Works of ${p.alice}` } as never)).id,
    send: (s, p, id) => setCompanySmtp(config, s, p.aliceGhii, id, { host: '192.88.98.1', fromAddress: 'works@example.org', username: 'works', password: 'pw' } as never),
    left: async (s, _p, id) => some(await s.getCompanySmtp(id)),
  },
  'a group of AIMEATs': {
    waits: 'listDistributionGroups', stores: 'insertDistributionGroup',
    send: (s, p) => createGroup(s, { owner: p.alice, isOperator: false }, { name: 'Pilots' }),
    left: (s, p) => groupsOf(s, p.alice),
  },
  'a package given to one AIMEAT': {
    waits: 'findSingleNodeGroup', stores: 'insertDistributionGroup',
    before: (s, p) => kit(s, p.alice),
    send: (s, p) => grantEntitlement(s, { owner: p.alice, isOperator: false }, { groupId: `kit::${p.alice}`, nodeId: 'aimeat-customer-001' },
      new Map([['aimeat-customer-001', { nodeId: 'aimeat-customer-001', url: 'https://n1.example', publicKey: 'k1'.repeat(22), status: 'active' } as unknown as PeerInfo]]), { repository: true }),
    left: (s, p) => groupsOf(s, p.alice),
  },
  'a package': {
    waits: 'countPackageGroups', stores: 'createPackage',
    send: (s, p) => kit(s, p.alice),
    left: (s, p) => packagesOf(s, p.alice),
  },
  'a new version of a package': {
    waits: 'listVersions', stores: 'createPackage',
    before: (s, p) => kit(s, p.alice),
    send: (s, p) => addPackageVersion({ storage: s, config }, { owner: p.alice }, { groupId: `kit::${p.alice}`, components: [part('more')], status: 'published' } as never),
    left: async (s, p) => (await s.listVersions(`kit::${p.alice}`, 10, 0)).versions.filter(v => v.author === p.alice && v.components.some(c => c.id === 'more')),
  },
  'an imported package': {
    waits: 'countPackageGroups', stores: 'createPackage',
    send: (s, p) => importParsedPackage({ storage: s, config }, { owner: p.alice }, { parsed: { name: 'kit', description: 'A kit', components: [part('core')] } as never, via: 'pull' } as never),
    left: (s, p) => packagesOf(s, p.alice),
  },
  'an installed package': {
    waits: 'getLatestPublished', stores: 'createInstance',
    before: (s, p) => kit(s, p.bob),
    send: (s, p) => installPackage({ storage: s, config }, { owner: p.alice, ownerGhii: p.aliceGhii, sub: p.alice, roles: ['owner'], scopes: [] }, { groupId: `kit::${p.bob}` }),
    left: async (s, p) => (await s.listInstances({ owner: p.alice, limit: 10 })).instances,
  },
  'an extension of a package': {
    waits: 'getExtension', stores: 'createExtension',
    send: (s, p) => registered(s, p, 'extension', `ext-${p.alice}`, JSON.stringify(extensionParts('clock'))),
    left: (s, p) => s.listExtensions({ installedBy: p.alice }),
  },
  'a cortex of a package': {
    waits: 'getCortexExtension', stores: 'createCortexExtension',
    send: (s, p) => registered(s, p, 'cortex', `cx-${p.alice}`, JSON.stringify({ manifest: cortexManifest('demo', p.alice), libs: LIBS })),
    left: cortexesOf, rows: 2,
  },
  'an app of a package': {
    waits: 'getLatestVersionNumber', stores: 'createApp',
    send: (s, p) => registered(s, p, 'app', 'notes.html', HTML),
    left: (s, p) => appsOf(s, p.alice),
  },
  'an extension': {
    waits: 'listExtensions', stores: 'createExtension',
    send: async (s, p) => {
      const parts = extensionParts(`ext-${p.alice}`);
      const built = buildExtensionRecordFromManifest(parts.manifest, parts.scripts, config, p.alice, now());
      if (!built.ok) throw new Error(built.message);
      return writeExtensionRecord({ storage: s, config }, built.record, { existing: null, ownerName: p.alice, actor: p.aliceGhii, isOperator: false });
    },
    left: (s, p) => s.listExtensions({ installedBy: p.alice }),
  },
  'a cortex': {
    waits: 'getCortexExtension', stores: 'createCortexExtension',
    send: (s, p) => installCortex({ storage: s, config }, cortexCaller(p), { manifest: cortexManifest(`cx-${p.alice}`, p.alice), libs: LIBS }),
    left: cortexesOf, rows: 2,
  },
  'a cortex stored in place': {
    waits: 'getCortexExtension', stores: 'createCortexExtension',
    send: (s, p) => upsertCortex({ storage: s, config }, cortexCaller(p), { name: `cx-${p.alice}`, manifest: cortexManifest(`cx-${p.alice}`, p.alice), libs: LIBS }),
    left: cortexesOf, rows: 2,
  },
  'the library files of a cortex': {
    waits: 'getReleasedComponentName', stores: 'setCortexLibFile',
    send: (s, p) => installCortex({ storage: s, config }, cortexCaller(p), { manifest: cortexManifest(`cx-${p.alice}`, p.alice), libs: LIBS }),
    left: cortexesOf, rows: 2,
  },
  'new library files of a cortex that is there': {
    waits: 'getCortexLibFile', stores: 'setCortexLibFile',
    before: (s, p) => installCortex({ storage: s, config }, cortexCaller(p), { manifest: cortexManifest(`cx-${p.alice}`, p.alice), libs: LIBS }),
    send: (s, p) => upsertCortex({ storage: s, config }, cortexCaller(p), {
      name: `cx-${p.alice}`, manifest: cortexManifest(`cx-${p.alice}`, p.alice).replace('version: 1.0.0', 'version: 1.1.0'), libs: { 'demo.js': 'window.demo = 2;' },
    }),
    left: async (s, p) => some(await s.getCortexLibFile(`cx-${p.alice}`, 'demo.js')).filter(lib => String(lib).includes('demo = 2')),
  },
  'an instance of an extension': {
    waits: 'getExtensionInstance', stores: 'createExtensionInstance',
    before: async (s, p) => {
      await s.createExtension({
        name: `ext-${p.alice}`, version: '1.0.0', description: 'A clock', author: p.alice, status: 'active', requiredApis: [], actions: [], config: {},
        limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] },
        instances: { supported: true, configSchema: { properties: {} } }, installedBy: p.alice, installedAt: now(),
      } as never);
    },
    send: (s, p) => request(s, p.alice, `/v1/extensions/ext-${p.alice}/instances`, { id: 'home' }),
    left: (s, p) => s.listExtensionInstances(`ext-${p.alice}`),
  },
  'a listing in the gallery': {
    waits: 'getListingByPackage', stores: 'createTemplateListing',
    before: (s, p) => kit(s, p.alice),
    send: (s, p) => request(s, p.alice, '/v1/templates', { packageGroupId: `kit::${p.alice}`, title: 'Kit', description: 'A kit' }),
    left: listingsOf,
  },
  'a package proposed for the gallery': {
    waits: 'getListingByPackage', stores: 'createTemplateListing',
    before: (s, p) => kit(s, p.alice),
    send: (s, p) => request(s, p.alice, `/v1/packages/${encodeURIComponent(`kit::${p.alice}`)}/propose`, {}),
    left: listingsOf,
  },
};
const each = Object.entries(WRITERS);

/** Dave takes the free name, with a balance of his own. */
async function daveTakes(s: TestStorage, name: string): Promise<void> {
  const at = now();
  await s.createOwner({ name, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: ghiiOf(name), username: name, nodeId: NODE, ownerName: name, displayName: 'Dave', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  await purse(s, name);
}
/** holdFirst that ends with the test: a case that fails early must not leave the shared storage held. */
function hold(...args: Parameters<typeof holdFirst<TestStorage>>): ReturnType<typeof holdFirst> {
  const held = holdFirst(...args);
  onTestFinished(() => { held.release(); held.restore(); });
  return held;
}
/** The code a write answers, whether it throws it, returns it as a refusal or is a route's answer. */
async function codeOf(work: Promise<unknown>): Promise<unknown> {
  try {
    const a = await work as { code?: string; refusal?: { code: string } } | undefined;
    return a?.refusal?.code ?? a?.code ?? 'nothing';
  } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

describe.each(names)('an app, a package, a capability or a company beside an account erasure: %s', which => {
  beforeEach(() => {
    setThisNodeId(NODE);
    signing.during = async () => undefined;
    setActiveEmailService({ enabled: true, sendRaw: async () => true } as unknown as EmailService);
  });

  const start = async (w: Writer) => {
    const s = storageOf(which);
    const p = await people(s);
    const ref = String(await w.before?.(s, p) ?? '');
    return { s, p, ref };
  };

  describe.each([['nobody', false], ['somebody else', true]] as const)('and %s takes the name', (_who, taken) => {
    it.each(each)('%s that waited while the account was erased is refused and stores nothing', async (_what, w) => {
      const { s, p, ref } = await start(w);
      const held = hold(s, w.waits, 'after', w.on);
      const sending = codeOf(w.send(s, p, ref));
      // An answer before the read means that the fixture was refused, and the test proves nothing.
      expect(await Promise.race([held.began.then(() => 'waiting'), sending])).toBe('waiting');
      await eraseOwner(s, NODE, p.alice, config);
      if (taken) await daveTakes(s, p.alice);
      held.release();
      const code = await sending;
      held.restore();
      expect({ code, left: await w.left(s, p, ref) }).toEqual({ code: w.gone ?? 'ACCOUNT_GONE', left: [] });
    }, 60_000);
  });

  it.each(each)('%s held right before its insert while the erasure runs is not there for the next holder', async (_what, w) => {
    const { s, p, ref } = await start(w);
    const held = hold(s, w.stores);
    const sending = codeOf(w.send(s, p, ref));
    expect(await Promise.race([held.began.then(() => 'inserting'), sending])).toBe('inserting');
    const erasing = eraseOwner(s, NODE, p.alice, config);
    await settledOrWaiting(erasing);
    held.release();
    await Promise.all([erasing, sending]);
    held.restore();
    await daveTakes(s, p.alice);
    expect(await w.left(s, p, ref)).toEqual([]);
  }, 60_000);

  it.each(each)('%s is stored when nobody is erased', async (_what, w) => {
    const { s, p, ref } = await start(w);
    expect(await codeOf(w.send(s, p, ref))).toBe('nothing');
    expect(await w.left(s, p, ref)).toHaveLength(w.rows ?? 1);
  }, 60_000);

  it('a purchase whose buyer is erased after the pacing leaves no purchase and no line in the next holder\'s ledger', async () => {
    const { s, p } = await start(WRITERS['a purchase in the app store']!);
    signing.during = async () => { await eraseOwner(s, NODE, p.alice, config); await daveTakes(s, p.alice); };
    expect(await codeOf(buy(s, p.alice, p.bob))).toBe('ACCOUNT_GONE');
    expect(await s.listAppPurchasesByBuyer(p.aliceGhii, ALL_PURCHASES)).toEqual([]);
    expect(await s.getTransactions(p.aliceGhii, 10)).toEqual([]);
    expect((await s.getGHII(p.aliceGhii))?.morselBalance).toBe(100);
  }, 60_000);

  it('the node\'s own extensions install under the name with no account', async () => {
    const s = storageOf(which);
    const seeded = await seedBuiltinExtensions(s, config);
    expect(seeded.refused).toEqual([]);
    // A shared PostgreSQL test database may hold them already.
    expect([...seeded.installed, ...seeded.updated, ...seeded.unchanged].length).toBeGreaterThan(0);
  }, 60_000);

  it('a visitor from another node, whose account is not here, makes a company and a capability as before', async () => {
    const s = storageOf(which);
    const visitor = `dave${randomUUID().slice(0, 8)}@their-node-001`;
    await createCompany(s, visitor, { name: `Works of ${visitor.split('@')[0]}` } as never);
    expect(await s.listCompanies({ ownerGhii: visitor } as never)).toHaveLength(1);
    const made = await createCapability({ storage: s, config }, { gaii: visitor, isOperator: false }, { name: 'Clock', summary: 'Tells the time', visibility: 'private', status: 'active', callable: true });
    expect(made).toMatchObject({ ok: true });
    expect(await s.listCapabilitiesByOwner(visitor)).toHaveLength(1);
  });
});
