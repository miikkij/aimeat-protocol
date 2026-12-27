/**
 * @file test/unit/app-catalogue-tag-filter.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tag filter of the app catalogue, on SQLite and, when DATABASE_URL is set, on
 *   PostgreSQL (security review portion 60, F-0bf231ced5 and F-f9c1576189). One stored app whose
 *   manifest has no list of tags does not stop the search for everybody; the filter compares with the
 *   entries of manifest.tags alone, so the rest of the manifest cannot be read through it; a restored
 *   backup without a valid list is stored with an empty one; and the page of the catalogue is held to
 *   1..200 rows from a start of 0 or more.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-catalogue-tag-filter.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The restore case makes its owner's account; no assertion changed.
 *   v1.0.0 — 2026-12-25 — Initial. Red on the old code: PostgreSQL threw a TypeError on the search,
 *     SQLite matched owner-only text of the manifest, the restored manifest had no tags, and a limit
 *     of -1 reached the storage.
 */
import { afterEach, describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { standingAccount } from '../helpers/standing-account.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { catalogueAppPage, cataloguePageBounds } from '../../src/services/app/catalogue-page.js';
import { putDevGrant } from '../../src/services/app-rights/dev-grant.js';
import { restoreAppsBackup, type ParsedAppsBackup } from '../../src/services/apps-backup/import.js';

requirePostgresWhenAsked('app-catalogue-tag-filter');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const NODE = 'node-test';
const config = (): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE, maxAppsPerAgent: 0 });

// The PostgreSQL database is shared by the files of a run, and an app without tags is not a thing to leave in it.
const made: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const remove of made.splice(0)) await remove(); });

async function app(s: TestStorage, owner: string, filename: string, manifest: Record<string, unknown>, parked = false): Promise<void> {
  made.push(() => s.deleteApp(`${owner}@${NODE}`, filename));
  const data = Buffer.from(`<p>${filename}</p>`);
  await s.createApp({
    ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename, versionNumber: 1,
    manifest: { name: filename, description: 'd', version: '1.0.0', category: 'tool', authorDisplay: owner, usesCortex: [], ...manifest } as never,
    mimeType: 'text/html', size: data.length, data, createdAt: new Date().toISOString(), ...(parked ? { parked: true } : {}),
  });
}

/** An owner, and a tag no other case of the shared database uses. */
const fresh = () => { const t = randomUUID().slice(0, 8); return { owner: `alice${t}`, other: `bob${t}`, tag: `garden-${t}` }; };
const listed = async (s: TestStorage, tag: string) => {
  const r = await s.listApps({ tag });
  return { files: r.apps.map(a => a.filename).sort(), total: r.total };
};

describe.each(names)('the tag filter of the catalogue: %s', which => {
  it('apps whose manifest has no list of tags do not stop the search', async () => {
    const s = storageOf(which);
    const { owner, other, tag } = fresh();
    await app(s, owner, 'tagged.html', { tags: ['other', tag] });
    // Unlisted, as an app restored by somebody who shares it with nobody.
    await app(s, other, 'none.html', {}, true);
    await app(s, other, 'null.html', { tags: null });
    await app(s, other, 'text.html', { tags: tag });
    await app(s, other, 'object.html', { tags: { a: tag } });
    expect(await listed(s, tag)).toEqual({ files: ['tagged.html'], total: 1 });
    expect((await s.listAppsWithContent({ tag })).apps.map(a => a.filename)).toEqual(['tagged.html']);
    // The other searches still list the rows without a list of tags.
    expect((await s.listApps({ ownerGaii: `${other}@${NODE}` })).total).toBe(4);
  });

  it('the filter reads nothing but the tags: not a field of the owner alone, and no wildcard', async () => {
    const s = storageOf(which);
    const { owner, tag } = fresh();
    await app(s, owner, 'notes.html', { tags: [tag], authorshipLog: [{ by: `carol-${tag}`, at: '2026-12-01' }], category: `cat-${tag}` });
    for (const probe of [`carol-${tag}`, `cat-${tag}`, `authorshipLog%by":"carol-${tag}`, `garden%${tag.slice(7)}`, `garden_${tag.slice(7)}`]) {
      expect(await listed(s, probe), probe).toEqual({ files: [], total: 0 });
    }
    expect(await listed(s, tag)).toEqual({ files: ['notes.html'], total: 1 });
  });

  it('the apps somebody helps to build are filtered the same: one without a list of tags does not stop the list', async () => {
    const s = storageOf(which);
    const { owner, other, tag } = fresh();
    for (const [file, manifest] of [['tagged.html', { tags: [tag] }], ['number.html', { tags: 5 }], ['object.html', { tags: { a: tag } }], ['none.html', {}]] as const) {
      await app(s, owner, file, manifest);
      await putDevGrant(s, { appId: `${owner}/${file}`, account: other, level: 1, grantedBy: `${owner}@${NODE}` });
    }
    const viewer = { principal: `${other}@${NODE}`, ownerGhii: `${other}@${NODE}`, anonymous: false, auth: null, operator: false };
    const build = async (list: Record<string, unknown>) => {
      const page = await catalogueAppPage(s, config(), viewer, { own: false, building: true, list });
      return 'refusal' in page ? page.refusal : { files: page.apps.map(a => a.filename).sort(), total: page.total };
    };
    expect(await build({ tag })).toEqual({ files: ['tagged.html'], total: 1 });
    expect(await build({})).toEqual({ files: ['none.html', 'number.html', 'object.html', 'tagged.html'], total: 4 });
  });

  it('use kept: a tag with other signs in it, a second page and the other filters answer as before', async () => {
    const s = storageOf(which);
    const { owner, tag } = fresh();
    const odd = `50%_"${tag}`;
    for (const n of [1, 2, 3]) await app(s, owner, `a${n}.html`, { tags: [odd, tag], category: n === 3 ? 'game' : 'tool' });
    expect((await listed(s, odd)).total).toBe(3);
    expect((await listed(s, tag)).total).toBe(3);
    const page = await s.listApps({ tag, limit: 2, offset: 2 });
    expect([page.apps.length, page.total]).toEqual([1, 3]);
    expect((await s.listApps({ tag, category: 'game' })).apps.map(a => a.filename)).toEqual(['a3.html']);
  });

  it('a restored backup without a valid list of tags is stored with an empty list, and one with a list keeps it', async () => {
    const s = storageOf(which);
    const { owner, tag } = fresh();
    await standingAccount(s, owner);
    const version = (manifest: Record<string, unknown>) => {
      const data = Buffer.from('<p>old</p>');
      return [{ version: 1, mimeType: 'text/html', size: data.length, createdAt: new Date().toISOString(), data, manifest: { name: 'Old', description: 'd', version: '1.0.0', category: 'tool', ...manifest } as never }];
    };
    const parsed: ParsedAppsBackup = {
      source: { nodeId: NODE, owner }, exportedAt: new Date().toISOString(), extensions: [],
      apps: [
        { filename: 'old.html', name: 'Old', protected: false, versions: version({}) },
        { filename: 'text.html', name: 'Old', protected: false, versions: version({ tags: 'x' }) },
        { filename: 'kept.html', name: 'Old', protected: false, versions: version({ tags: [tag, 'two'] }) },
      ],
    };
    const out = await restoreAppsBackup(s, { owner, ownerGhii: `${owner}@${NODE}`, parsed, selections: parsed.apps.map(a => ({ filename: a.filename })), config: config() });
    expect({ errors: out.errors, created: out.apps_created.sort() }).toEqual({ errors: [], created: ['kept.html', 'old.html', 'text.html'] });
    const tagsOf = async (f: string) => (await s.getApp(`${owner}@${NODE}`, f))!.manifest.tags;
    expect([await tagsOf('old.html'), await tagsOf('text.html'), await tagsOf('kept.html')]).toEqual([[], [], [tag, 'two']]);
  });
});

describe('the page of the catalogue', () => {
  it('is 1 to 200 rows from 0 on, 50 when none is asked', () => {
    expect(cataloguePageBounds(-1, -7)).toEqual({ limit: 1, offset: 0 });
    expect(cataloguePageBounds(5000, 10)).toEqual({ limit: 200, offset: 10 });
    expect(cataloguePageBounds(undefined, undefined)).toEqual({ limit: 50, offset: 0 });
    expect(cataloguePageBounds(NaN, NaN)).toEqual({ limit: 50, offset: 0 });
    expect(cataloguePageBounds(20, 40)).toEqual({ limit: 20, offset: 40 });
  });

  it('catalogueAppPage hands no unbounded page to the storage, whoever calls it', async () => {
    const s = storageOf('sqlite');
    const { owner } = fresh();
    for (const n of [1, 2, 3]) await app(s, owner, `p${n}.html`, { tags: [] });
    const viewer = { principal: `${owner}@${NODE}`, ownerGhii: `${owner}@${NODE}`, anonymous: false, auth: null, operator: false };
    const page = await catalogueAppPage(s, config(), viewer, { own: true, building: false, list: { limit: -1, offset: -1 } });
    expect('refusal' in page ? null : [page.apps.length, page.total]).toEqual([1, 3]);
  });
});
