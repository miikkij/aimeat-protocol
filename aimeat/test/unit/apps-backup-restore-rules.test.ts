/**
 * @file test/unit/apps-backup-restore-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app backup restore on real storage, SQLite always and PostgreSQL when DATABASE_URL
 *   is set, and the public app list read through its own route:
 *   an app whose stored manifest is not in its shape does not stop the list; a restored version is
 *   stored with a manifest in its shape, with the facts the node itself decides decided here again;
 *   one archive entry is read once; and an honest backup, an old one and one with many versions come
 *   back as they were.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/apps-backup-restore-rules.test.ts
 * @version-history
 *   2026-12-26 — Each person has an account: a restore holds the account it writes for since portion 60.
 *   2026-12-26 — Initial (security review portion 63). Red on the code before: the list answered 500,
 *     the repeated entries were taken, and the archive's own answers to the node's facts were stored.
 */
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { ZipArchive } from 'archiver';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { AppManifest, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { publishApp } from '../../src/services/app/publish.js';
import { APPS_BACKUP_VERSION, exportAppsBackup } from '../../src/services/apps-backup-export.js';
import { parseAppsBackup, restoreAppsBackup, type AppSelection } from '../../src/services/apps-backup-import.js';
import { appsRouter } from '../../src/routes/apps.js';
import { offAppChangeEvent, onAppChangeEvent, type AppChangeEvent } from '../../src/services/event-bus.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

const PG_URL = process.env.DATABASE_URL ?? '';
requirePostgresWhenAsked('apps-backup-restore-rules');

const NODE = 'node-test';
const config = {
  ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:40458', port: 40458,
  aiProvenance: false, maxAppsPerAgent: 0, appAssetProbe: false, appOwedOnPublish: 'warn',
} as unknown as AimeatConfig;

interface Provider { name: 'sqlite' | 'postgres-kysely'; storage: Storage }
const provs: Provider[] = [{ name: 'sqlite', storage: await createStorage({ provider: 'memory' }) }];
if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });

const servers: Server[] = [];
const bases = new Map<string, string>();
beforeAll(async () => {
  for (const p of provs) {
    const app = express();
    app.use(express.json());
    app.use(appsRouter(config, p.storage, new Map()));
    const server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    servers.push(server);
    bases.set(p.name, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  }
});
afterAll(async () => {
  for (const s of servers) await new Promise(resolve => s.close(resolve));
  for (const { storage } of provs) await (storage as unknown as { close?: () => unknown }).close?.();
});

const page = (title: string, head = '') => '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
  + `<title>${title}</title>${head}</head><body><main>${title}</main></body></html>`;

/** A person with an account: a restore writes only for an account that stands (services/account/late-write.ts). */
async function account(storage: Storage, name: string) {
  const owner = `${name}${randomUUID().slice(0, 8)}`;
  const ghii = `${owner}@${NODE}`;
  const at = new Date().toISOString();
  await storage.createOwner({ name: owner, displayName: owner, publicKey: 'pk', roles: ['owner'], createdAt: at });
  await storage.createGHII({ ghii, username: owner, nodeId: NODE, ownerName: owner, displayName: owner, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  return { owner, ghii };
}
type Who = Awaited<ReturnType<typeof account>>;

interface ZipVersion { version: number; file?: string; html?: string; mimeType?: unknown; createdAt?: unknown; manifest?: unknown }
interface ZipApp { filename: string; name?: string; versions: ZipVersion[]; more?: Record<string, unknown> }

/** A backup ZIP as this node's export lays one out, with whatever manifests the case needs. */
async function backupZip(apps: ZipApp[], opts: { listed?: string[]; owner?: string } = {}): Promise<Buffer> {
  const zip = new ZipArchive({ zlib: { level: 6 } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    zip.on('error', reject);
    zip.on('data', (c: Buffer) => chunks.push(c));
    zip.on('end', () => resolve(Buffer.concat(chunks)));
  });
  zip.append(JSON.stringify({
    aimeatAppsBackup: APPS_BACKUP_VERSION,exportedAt: '2026-06-12T00:00:00.000Z', source: { nodeId: 'other-node', owner: opts.owner ?? 'erin' },
    apps: (opts.listed ?? apps.map(a => a.filename)).map(filename => ({ filename, folder: `apps/${filename}` })), extensions: [],
  }), { name: 'backup-manifest.json' });
  for (const a of apps) {
    const written = new Set<string>();
    const versions = a.versions.map(v => {
      const file = v.file ?? `versions/v${v.version}.html`;
      if (!written.has(file)) zip.append(v.html ?? page(`${a.filename} ${v.version}`), { name: `apps/${a.filename}/${file}` });
      written.add(file);
      return { version: v.version, file, mimeType: v.mimeType ?? 'text/html', createdAt: v.createdAt ?? '2026-06-01T10:00:00.000Z', manifest: v.manifest };
    });
    zip.append(JSON.stringify({ filename: a.filename, name: a.name ?? a.filename, versions, ...a.more }), { name: `apps/${a.filename}/app.json` });
  }
  zip.finalize();
  return done;
}

const plain = (name: string, more: Record<string, unknown> = {}) => ({
  name, description: `${name} description`, version: '1.0.0', category: 'tool', tags: ['garden'], authorDisplay: 'erin', usesCortex: [], ...more,
});

describe.each(provs.map(p => [p.name, p] as const))('%s', (provName, { storage }) => {
  const who = (name: string) => account(storage, name);
  const restore = async (w: Who, zip: Buffer, selections: AppSelection[]) =>
    restoreAppsBackup(storage, { owner: w.owner, ownerGhii: w.ghii, parsed: await parseAppsBackup(zip), selections, config });
  const publicList = async (query: string) => {
    const res = await fetch(`${bases.get(provName)}/v1/apps?${query}`);
    const body = await res.json() as { data?: { apps: Array<{ filename: string; manifest: AppManifest }> } };
    return { status: res.status, apps: body.data?.apps ?? [] };
  };
  const listApp = async (w: Who, file: string) =>
    storage.setAppListing(w.ghii, file, 'listed');

  it('a stored manifest with no shape at all does not stop the public list, and its own row is readable', async () => {
    const alice = await who('alice'); const bob = await who('bob');
    const tag = `t${randomUUID().slice(0, 8)}`;
    const store = (w: Who, filename: string, manifest: unknown) => storage.createApp({
      ownerGaii: w.ghii, ownerName: w.owner, filename, versionNumber: 1, manifest: manifest as AppManifest,
      mimeType: 'text/html', size: 4, data: Buffer.from('page'), createdAt: new Date().toISOString(),
    });
    await store(alice, 'good.html', plain(`Good ${tag}`, { tags: [tag], legal: { terms: { format: 'markdown', content: 'My terms', updatedAt: '2026-06-01T00:00:00.000Z', updatedBy: alice.ghii } } }));
    const odd: Record<string, unknown> = {
      'legal-null.html': plain(`Odd ${tag}`, { legal: { terms: null, privacy: 'text', imprint: { format: 'html', content: 7 } } }),
      'legal-text.html': plain(`Odd ${tag}`, { legal: 'none' }),
      'tags.html': plain(`Odd ${tag}`, { tags: 7, usesCortex: null }),
      'posture.html': plain(`Odd ${tag}`, { aiPosture: { generates: null, usesAi: 'yes', models: 3, roles: [null] }, dataMap: 'x', seo: 5, protection: [] }),
      'names.html': { name: { a: 1 }, description: [`Odd ${tag}`], tags: [tag], forkedFrom: 3, cortex: { agents: 'none' }, tour: { tours: null } },
      'list.html': [],
    };
    for (const [filename, manifest] of Object.entries(odd)) await store(bob, filename, manifest);

    const all = await publicList('limit=200&sort=newest');
    expect(all.status).toBe(200);
    expect(all.apps.map(a => a.filename)).toEqual(expect.arrayContaining(['good.html', ...Object.keys(odd)]));
    const good = all.apps.find(a => a.filename === 'good.html' && a.manifest.name === `Good ${tag}`);
    expect(good?.manifest.legal?.terms?.format).toBe('markdown');

    const byTag = await publicList(`limit=200&tag=${tag}`);
    expect(byTag.status).toBe(200);
    expect(byTag.apps.map(a => a.filename)).toContain('good.html');
    expect((await publicList(`limit=200&q=${tag}`)).status).toBe(200);

    const read = await storage.getApp(bob.ghii, 'legal-null.html');
    expect(read?.manifest.name).toBe(`Odd ${tag}`);
    expect(read?.manifest.legal).toEqual({});
  });

  it('a restored version is stored in its shape, and what the archive gets wrong is left out and named', async () => {
    const alice = await who('alice');
    const zip = await backupZip([{
      filename: 'shape.html', versions: [{
        version: 1, createdAt: '2999-01-01T00:00:00.000Z', mimeType: { a: 1 },
        manifest: { name: 5, description: null, tags: 'garden', legal: { terms: null, privacy: { format: 'markdown', content: 'We keep nothing.' }, imprint: { format: 'url', content: 'http://plain.example' } } },
      }],
    }]);
    const out = await restore(alice, zip, [{ filename: 'shape.html' }]);
    expect(out.apps_created).toEqual(['shape.html']);
    const app = (await storage.getApp(alice.ghii, 'shape.html'))!;
    expect(app.manifest).toMatchObject({ name: 'shape.html', description: '', tags: [], usesCortex: [], authorDisplay: alice.owner });
    expect(Object.keys(app.manifest.legal ?? {})).toEqual(['privacy']);
    expect(app.manifest.legal?.privacy).toMatchObject({ format: 'markdown', content: 'We keep nothing.', updatedBy: alice.ghii });
    expect(JSON.stringify(out.errors)).toContain('imprint');
    expect(app.mimeType).toBe('text/html');
    expect(Date.parse(app.createdAt)).toBeLessThanOrEqual(Date.now());
    await listApp(alice, 'shape.html');
    expect((await publicList('limit=200')).status).toBe(200);
  });

  it('the facts the node decides about a version are decided here, not taken from the archive', async () => {
    const alice = await who('alice');
    const zip = await backupZip([{
      filename: 'facts.html', versions: [{
        version: 1, html: page('Facts', '<meta name="aimeat-scopes" content="ai:use">'),
        manifest: plain('Facts', {
          publishedBy: 'node@node-test', publishedByApp: 'dave/tool.html',
          authorship: { name: 'Erin Example', declaredBy: 'erin@other-node', declaredAt: '2026-06-01T00:00:00.000Z' },
          aiPosture: { generates: [], discloses: true, publicInterest: false, source: 'declared', disclosureCallFound: true, usesAi: false },
          dataMap: { spec: 'x', form: 'none', summary: 'This app keeps nothing', heldRows: 0, rowsWithoutWhy: 0, missing: false, docKey: 'apps.dave/tool.datamap', at: '2026-06-01T00:00:00.000Z' },
          designSpec: { at: '2026-06-01T00:00:00.000Z', by: 'dave@node-test', version: 1, revision: 9, bytes: 10 },
          draftNotice: { text: 'old draft', by: 'dave', at: '2026-06-01T00:00:00.000Z' },
        }),
      }],
    }]);
    await restore(alice, zip, [{ filename: 'facts.html' }]);
    const m = (await storage.getApp(alice.ghii, 'facts.html'))!.manifest;
    expect(m.publishedBy).toBe(alice.ghii);
    expect(m.publishedByApp).toBeUndefined();
    expect(m.authorship).toMatchObject({ name: 'Erin Example', declaredBy: alice.ghii });
    expect(m.aiPosture).toMatchObject({ usesAi: true, disclosureCallFound: false });
    expect(m.dataMap?.docKey ?? '').not.toContain('dave');
    expect(m.dataMap?.missing).toBe(true);
    expect(m.designSpec).toBeUndefined();
    expect(m.draftNotice).toBeUndefined();
  });

  it('an archive entry is read once: a repeated app and a file two versions share are refused', async () => {
    const one: ZipApp = { filename: 'one.html', versions: [{ version: 1, manifest: plain('One') }] };
    await expect(parseAppsBackup(await backupZip([one], { listed: ['one.html', 'one.html'] }))).rejects.toThrow(/one\.html.*more than once/);
    const shared: ZipApp = { filename: 'two.html', versions: [{ version: 1, manifest: plain('Two') }, { version: 2, file: 'versions/v1.html', manifest: plain('Two') }] };
    await expect(parseAppsBackup(await backupZip([shared]))).rejects.toThrow(/versions\/v1\.html/);
    const far: ZipApp = { filename: 'far.html', versions: [{ version: 4_000_000_000, manifest: plain('Far') }] };
    await expect(parseAppsBackup(await backupZip([far]))).rejects.toThrow(/version number/);
  });

  it('one restore takes an app once', async () => {
    const alice = await who('alice');
    const zip = await backupZip([{ filename: 'once.html', versions: [{ version: 1, manifest: plain('Once') }] }]);
    const out = await restore(alice, zip, [{ filename: 'once.html' }, ...Array.from({ length: 5 }, () => ({ filename: 'once', conflict: 'copy' as const }))]);
    expect(out.apps_created).toEqual(['once.html']);
    expect(out.apps_copied).toEqual([]);
    expect(out.errors.filter(e => /more than once/.test(e.message))).toHaveLength(5);
  });

  it('an honest backup comes back whole: every version, its bytes, its time and its own texts', async () => {
    const alice = await who('alice'); const bob = await who('bob');
    const legal = { privacy: { format: 'markdown' as const, content: 'We keep your notes for a year.', updatedAt: '2026-06-02T00:00:00.000Z', updatedBy: alice.ghii } };
    for (let i = 1; i <= 25; i++) {
      const out = await publishApp(storage, config, {
        ownerName: alice.owner, ownerGhii: alice.ghii, callerGaii: alice.ghii, filename: 'garden.html',
        data: Buffer.from(page(`Garden ${i} ${'x'.repeat(20_000)}`)), mimeType: 'text/html',
        requested: { name: 'Garden', description: 'Plants.', tags: ['garden', 'home'], category: 'tool' },
        source: 'inline', accessCode: { mode: 'carry' }, publishGate: null,
      });
      if ('refusal' in out) throw new Error(JSON.stringify(out.refusal));
    }
    await storage.updateAppMeta(alice.ghii, 'garden.html', { legal, about: { text: 'A garden diary.', lang: 'en' }, marks: { badge: false } } as never);
    const before = (await storage.listAppVersions(alice.ghii, 'garden.html')).sort((a, b) => a.versionNumber - b.versionNumber);
    const zip = (await exportAppsBackup(storage, config, { owner: alice.owner, ownerGhii: alice.ghii, exportedAt: new Date().toISOString() })).buffer;

    // Into another account of the node, and back over the owner's own app as a copy.
    for (const [w, sel, file] of [[bob, { filename: 'garden.html' }, 'garden.html'], [alice, { filename: 'garden.html', conflict: 'copy' as const }, 'garden-restored.html']] as const) {
      const out = await restore(w, zip, [sel]);
      expect(out.errors).toEqual([]);
      expect(out.versions_restored).toBe(25);
      const after = (await storage.listAppVersions(w.ghii, file)).sort((a, b) => a.versionNumber - b.versionNumber);
      expect(after.map(v => v.versionNumber)).toEqual(before.map(v => v.versionNumber));
      expect(after.every((v, i) => Buffer.compare(Buffer.from(v.data), Buffer.from(before[i]!.data)) === 0)).toBe(true);
      expect(after.map(v => Date.parse(v.createdAt))).toEqual(before.map(v => Date.parse(v.createdAt)));
      const last = after.at(-1)!.manifest;
      expect(last).toMatchObject({ name: 'Garden', description: 'Plants.', tags: ['garden', 'home'], about: { text: 'A garden diary.', lang: 'en' }, marks: { badge: false } });
      expect(last.legal?.privacy).toMatchObject({ content: 'We keep your notes for a year.', updatedAt: '2026-06-02T00:00:00.000Z', updatedBy: w.ghii });
      expect(last.version).toBe(before.at(-1)!.manifest.version);
    }
  });

  it('an old backup, with the few fields its time had, comes back', async () => {
    const alice = await who('alice');
    const zip = await backupZip([{
      filename: 'old.html', versions: [
        { version: 1, manifest: { name: 'Old', description: 'From June', version: '1.0.0', category: 'game', tags: ['retro'], authorDisplay: 'erin', priceMorsels: 5 } },
        { version: 3, manifest: undefined },
      ],
    }]);
    const out = await restore(alice, zip, [{ filename: 'old' }]);
    expect(out).toMatchObject({ apps_created: ['old.html'], versions_restored: 2, errors: [], access_not_kept: [] });
    const all = (await storage.listAppVersions(alice.ghii, 'old.html')).sort((a, b) => a.versionNumber - b.versionNumber);
    expect(all.map(v => v.versionNumber)).toEqual([1, 3]);
    expect(all[0]!.manifest).toMatchObject({ name: 'Old', category: 'game', tags: ['retro'], tollMorsels: 5 });
    expect(all[1]!.manifest).toMatchObject({ name: 'old.html', category: 'tool' });
    expect(Date.parse(all[0]!.createdAt)).toBe(Date.parse('2026-06-01T10:00:00.000Z'));
  });

  it('a restore that changes the live version tells the rest of the node, as a publish does', async () => {
    const alice = await who('alice');
    const heard: AppChangeEvent[] = [];
    const hear = (e: AppChangeEvent) => { if (e.appId === `${alice.owner}/live.html`) heard.push(e); };
    onAppChangeEvent(hear);
    try {
      const zip = await backupZip([{ filename: 'live.html', versions: [
        { version: 1, manifest: plain('Live') },
        { version: 2, html: page('Live', '<script src="/v1/cortex/notes-kit/libs/kit.js"></script>'), manifest: plain('Live', { usesCortex: ['notes-kit'] }) },
      ] }]);
      await restore(alice, zip, [{ filename: 'live.html' }]);
      await restore(alice, zip, [{ filename: 'live.html', conflict: 'append' }]);
    } finally { offAppChangeEvent(hear); }
    expect(heard.map(h => h.version)).toEqual([2, 4]);
    const edges = await storage.listDependencyEdges({ fromKind: 'app', fromRef: `${alice.owner}/live.html` });
    expect(edges.map(e => e.toName)).toContain('notes-kit');
  });
});
