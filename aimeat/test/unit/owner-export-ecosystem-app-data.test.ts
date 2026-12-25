/**
 * @file test/unit/owner-export-ecosystem-app-data.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account export has what the person's outside (ecosystem) apps stored in the person's
 *   name, app by app with the app's name, on both backends: a connected app's and a removed app's
 *   records, prior versions, files, board posts and connections, in the JSON export and in the ZIP
 *   files, and never a token, a secret or another account's app.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/owner-export-ecosystem-app-data.test.ts
 *   PostgreSQL: node --env-file=.env.test.postgres-kysely --import tsx scripts/test-unit-postgres.ts test/unit/owner-export-ecosystem-app-data.test.ts
 * @version-history
 *   2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yauzl from 'yauzl';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { ownerExportSections } from '../../src/services/owner-export/account-sections.js';
import { sectionsAsJsonObject } from '../../src/services/owner-export/json-stream.js';
import { CASCADE_TABLES_IN_EXPORT } from '../../src/services/owner-export/erasure-map.js';
import { exportPrincipals, measureExport } from '../../src/services/owner-export/parts.js';
import { buildExport } from '../../src/services/owner-export/build.js';
import { ensureExportFolder, exportFolderPath } from '../../src/services/owner-export/folders.js';
import type { ExportJob } from '../../src/services/owner-export/job-store.js';

requirePostgresWhenAsked('owner-export-ecosystem-app-data');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const SECRETS = ['APP-SECRET-CIPHERTEXT', 'APP-CONNECTION-CREDENTIAL', 'APP-CLIENT-SECRET', 'APP-KEY-CIPHERTEXT-1', 'APP-KEY-CIPHERTEXT-2'];
let exportDir: string;
let config: AimeatConfig;
beforeAll(() => {
  exportDir = mkdtempSync(join(tmpdir(), 'aimeat-export-apps-'));
  config = { ...loadConfig({}).config, nodeId: NODE, baseUrl: 'https://node.example', exportDir };
});
afterAll(() => { rmSync(exportDir, { recursive: true, force: true }); });

async function appStores(s: TestStorage, geai: string, said: string, board: string): Promise<void> {
  const at = now();
  const record = (key: string, value: unknown, version = 1) => s.setMemory({
    ownerGaii: geai, key, value, visibility: 'private', tags: [], ttlHours: null, version, trackable: true, createdAt: at, updatedAt: at,
  });
  await record('crm.customers', { said: `${said} first` });
  await record('crm.customers', { said }, 2);
  await record('ai.apikey.provider.p1', { encrypted: 'APP-KEY-CIPHERTEXT-1' });
  await record('ai.apikey.provider.p1', { encrypted: 'APP-KEY-CIPHERTEXT-2' }, 2);
  await s.createStorageFile({ ownerGaii: geai, key: 'reports/one.txt', data: Buffer.from(`file of ${said}`), size: Buffer.byteLength(`file of ${said}`), mimeType: 'text/plain', visibility: 'private', tags: [], createdAt: at });
  await s.createPost({ id: randomUUID(), boardId: board, authorGaii: geai, title: `post of ${said}`, body: 'x', tags: [], reactions: {}, createdAt: at });
  await s.createConnection({
    id: randomUUID(), principal: geai, mode: 'personal', provider: 'fake', instance: null, accountLabel: `account of ${said}`, externalId: randomUUID(),
    credential: 'APP-CONNECTION-CREDENTIAL', credentialShape: 'oauth2', scopes: [], expiresAt: null, status: 'active', lastOkAt: null, lastError: null,
    providerClientId: null, createdAt: at, updatedAt: at,
  });
  await s.upsertPrincipalProviderClient({ id: randomUUID(), provider: 'fake', instance: null, principal: geai, clientId: 'c', clientSecret: 'APP-CLIENT-SECRET', tenant: null, registeredAt: at });
  await s.setSecret({ ownerGaii: geai, name: 'KEY', ciphertext: 'APP-SECRET-CIPHERTEXT', setAt: at, updatedAt: at, usedBy: {}, hosts: [] });
}

/** Alice with one connected app and one she removed, and Bob with a connected app of the same name. */
async function seeded(s: TestStorage): Promise<People> {
  const p = await people(s);
  const at = now(), board = randomUUID();
  await s.createBoard({ id: board, name: 'Board', visibility: 'public', ownerGaii: p.bobGhii, allowedGaiis: [], createdAt: at });
  for (const [owner, ownerGhii] of [[p.alice, p.aliceGhii], [p.bob, p.bobGhii]] as const) {
    await s.createEcosystemApp({
      geai: `eco:drum-news#${ownerGhii}`, app: 'drum-news', owner, ownerGhii, displayName: 'Drum News', publicKey: 'k', scopes: [], dataAreas: [],
      status: 'active', createdAt: at, updatedAt: at, lastSeen: at,
    } as never);
  }
  await appStores(s, `eco:drum-news#${p.aliceGhii}`, 'connected app of alice', board);
  await appStores(s, `eco:old-desk#${p.aliceGhii}`, 'removed app of alice', board);
  await s.setMemory({
    ownerGaii: `eco:old-desk#${p.aliceGhii}`, key: 'ecosystem.removed', value: { removed_at: '2026-12-20T10:00:00.000Z', public_key: 'k' },
    visibility: 'private', tags: ['ecosystem'], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
  });
  await appStores(s, `eco:drum-news#${p.bobGhii}`, 'app of bob', board);
  return p;
}

interface AppEntry {
  app: string; display_name: string | null; geai: string; connected: boolean; removed_at?: string;
  memories: Array<{ key: string; value: { said?: string } }>; memory_history: Array<{ key: string; value: { said?: string } }>;
  storage_files: Array<{ key: string }>; board_posts: Array<{ title: string }>; boards_owned: unknown[]; actions_published: unknown[];
  consents_granted: unknown[]; connections: Array<{ account_label: string }>;
}

function entriesOf(path: string): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) { reject(err); return; }
      const out = new Map<string, string>();
      zip.on('entry', (e: yauzl.Entry) => {
        zip.openReadStream(e, (er, stream) => {
          if (er || !stream) { reject(er); return; }
          const chunks: Buffer[] = [];
          stream.on('data', (c: Buffer) => chunks.push(c));
          stream.on('end', () => { out.set(e.fileName, Buffer.concat(chunks).toString('utf8')); zip.readEntry(); });
        });
      });
      zip.on('end', () => { zip.close(); resolve(out); });
      zip.readEntry();
    });
  });
}

describe.each(names)('%s', (backend) => {
  it('the JSON export has an entry per app with its name and what it stored, and no secret', async () => {
    const s = storageOf(backend);
    const p = await seeded(s);
    const owner = (await s.getOwner(p.alice))!;
    const reader = readerFor({ storage: s, config }, { sub: p.alice, owner: p.alice, roles: ['owner'], scopes: [] });
    let text = '';
    for await (const piece of sectionsAsJsonObject(ownerExportSections({ storage: s, config }, { name: p.alice, owner, reader, memories: true, provenance: false }))) text += piece;
    const exported = JSON.parse(text) as Record<string, unknown>;

    const apps = exported.ecosystem_app_data as AppEntry[];
    expect(apps.map(a => ({ app: a.app, name: a.display_name, connected: a.connected, removed: a.removed_at ?? null }))).toEqual([
      { app: 'drum-news', name: 'Drum News', connected: true, removed: null },
      { app: 'old-desk', name: null, connected: false, removed: '2026-12-20T10:00:00.000Z' },
    ]);
    for (const [entry, said] of [[apps[0]!, 'connected app of alice'], [apps[1]!, 'removed app of alice']] as const) {
      expect(entry.memories.map(m => m.key).sort()).toEqual(['ai.apikey.provider.p1', 'crm.customers']);
      expect(entry.memories.find(m => m.key === 'crm.customers')!.value.said).toBe(said);
      expect(entry.memory_history.filter(m => m.key === 'crm.customers').map(m => m.value.said)).toContain(`${said} first`);
      expect(entry.storage_files.map(f => f.key)).toEqual(['reports/one.txt']);
      expect(entry.board_posts.map(b => b.title)).toEqual([`post of ${said}`]);
      expect(entry.connections.map(c => c.account_label)).toEqual([`account of ${said}`]);
    }
    for (const secret of SECRETS) expect(text, secret).not.toContain(secret);
    expect(text).not.toContain('app of bob');
    // The person's own records and the app list are where they were.
    expect(Array.isArray(exported.memories)).toBe(true);
    expect((exported.ecosystem_apps as Array<{ app: string }>).map(a => a.app)).toEqual(['drum-news']);

    // Every table the export map says this section carries is a list of each entry.
    const field: Record<string, keyof AppEntry> = {
      memory: 'memories', memory_history: 'memory_history', storage_files: 'storage_files', actions: 'actions_published',
      boards: 'boards_owned', board_posts: 'board_posts', consents: 'consents_granted', connections: 'connections',
    };
    const mapped = Object.entries(CASCADE_TABLES_IN_EXPORT).filter(([, w]) => 'sections' in w && w.sections.includes('ecosystem_app_data')).map(([t]) => t);
    expect(mapped.sort()).toEqual(Object.keys(field).sort());
    for (const table of mapped) for (const a of apps) expect(Array.isArray(a[field[table]!]), `${table} of ${a.app}`).toBe(true);
  });

  it('the ZIP files hold each app\'s records and file contents, and the plan counts them', async () => {
    const s = storageOf(backend);
    const p = await seeded(s);
    const principals = (await exportPrincipals(s, p.alice))!;
    expect(principals.apps).toEqual([`eco:drum-news#${p.aliceGhii}`, `eco:old-desk#${p.aliceGhii}`]);
    const sizes = await measureExport(s, principals);
    const without = await measureExport(s, { ghii: principals.ghii, agents: principals.agents });
    expect(sizes.files.count - without.files.count).toBe(2);
    expect(sizes.memories.count - without.memories.count).toBe(5);

    const job = {
      id: `exp-${randomUUID()}`, owner: p.alice, ghii: p.aliceGhii, parts: ['memories', 'files'], state: 'running', requested_by: p.aliceGhii,
      requested_at: '2026-12-25T10:00:00.000Z', estimate: {}, estimate_bytes: 0, folder: `${p.alice}/job`, attempts: 1,
    } as unknown as ExportJob;
    await ensureExportFolder(config, job.folder);
    const { volumes } = await buildExport({ storage: s, config }, job, new AbortController().signal, () => {});
    const files = await entriesOf(join(exportFolderPath(config, job.folder), volumes[0]!.file));

    const keysIn = (name: string) => (files.get(name) ?? '').trim().split('\n').filter(Boolean).map(l => (JSON.parse(l) as { key: string }).key).sort();
    expect(keysIn('memories/outside-apps/drum-news-0001.ndjson')).toEqual(['ai.apikey.provider.p1', 'crm.customers']);
    expect(keysIn('memories/outside-apps/old-desk-0001.ndjson')).toEqual(['ai.apikey.provider.p1', 'crm.customers']);
    expect(files.get('files/outside-apps/drum-news/reports/one.txt')).toBe('file of connected app of alice');
    expect(files.get('files/outside-apps/old-desk/reports/one.txt')).toBe('file of removed app of alice');
    const all = [...files.values()].join('\n');
    for (const secret of SECRETS) expect(all, secret).not.toContain(secret);
    expect(all).not.toContain('app of bob');
    const account = JSON.parse(files.get('account.json')!) as { ecosystem_app_data: AppEntry[] };
    expect(account.ecosystem_app_data.map(a => a.app)).toEqual(['drum-news', 'old-desk']);
    expect(account.ecosystem_app_data[0]).not.toHaveProperty('memories');
  });
});
