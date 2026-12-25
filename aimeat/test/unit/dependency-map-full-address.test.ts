/**
 * @file test/unit/dependency-map-full-address.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A use counts under the cortex or extension the address reaches, whichever address the
 *   app wrote. An app that loads `/v1/cortex/<owner>/<name>/libs/...` was filed under that text and the
 *   lists look a row up by the stored name, so the Libraries page counted the use nowhere.
 * @usage pnpm exec vitest run test/unit/dependency-map-full-address.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-25 — A short name two accounts keep counts for the first of them, which it now reaches.
 *   v1.0.0 — 2026-12-24 — Initial (incident-a-cortex-an-app-addresses-as-owner-name-is-counted-under-ano-mxttsikq).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { dependencyIndex, dependentsOf, refreshAppDependencies, usersOf } from '../../src/services/dependency-map.js';

let storage: Storage;
const now = new Date().toISOString();

async function cortex(name: string, installedBy: string) {
  await storage.createCortexExtension({
    name, namespace: installedBy, shortName: name, apiVersion: 'v1', version: '1.0.0', description: 'd', author: installedBy, tags: [],
    labels: {}, status: 'active', visibility: 'public', installedAt: now, installedBy, manifest: '', components: [],
    activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] },
  } as never);
}
async function extension(name: string, installedBy: string) {
  await storage.createExtension({
    name, version: '1.0.0', description: 'd', author: installedBy, status: 'active', requiredApis: [], actions: [], config: {},
    limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] }, installedBy, installedAt: now,
  } as never);
}
async function app(owner: string, filename: string, html: string) {
  await refreshAppDependencies(storage, { ownerName: owner, filename, versionNumber: 1, mimeType: 'text/html', data: Buffer.from(html) });
}
const lib = (address: string) => `<script src="/v1/cortex/${address}/libs/x.js"></script>`;
const call = (address: string) => `<script>fetch('/v1/ext/${address}/run')</script>`;

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  await cortex('plot', 'alice');
  await cortex('shipped', 'system@node');
  await cortex('bob/tools', 'bob');
  await cortex('alice/twice', 'alice');
  await cortex('bob/twice', 'bob');
  await extension('weather', 'alice');
  await app('carol', 'short.html', lib('plot') + call('weather'));
  await app('carol', 'full.html', lib('alice/plot') + call('alice%2Fweather'));
  await app('carol', 'both.html', lib('plot') + lib('alice/plot@1.0.0'));
  await app('carol', 'stranger.html', lib('bob/plot'));
  await app('carol', 'system.html', lib('system/shipped'));
  await app('bob', 'own.html', lib('tools'));
  await app('carol', 'only-holder.html', lib('tools'));
  await app('carol', 'ambiguous.html', lib('twice'));
}, 60_000);

const files = (d?: { apps: Array<{ filename: string }> }) => (d?.apps ?? []).map(a => a.filename).sort();

describe('a use counts under the record its address reaches', () => {
  it('the short name and the full name of one cortex are the same use, and an app that writes both counts once', async () => {
    const idx = await dependencyIndex(storage);
    expect(files(idx.byCortex.get('plot'))).toEqual(['both.html', 'full.html', 'short.html']);
    expect(idx.byCortex.get('plot')!.apps.find(a => a.filename === 'both.html')!.pinned).toBe('1.0.0');
    expect(idx.byCortex.has('alice/plot')).toBe(false);
  });

  it('another account\'s name is not this cortex', async () => {
    const idx = await dependencyIndex(storage);
    expect(files(idx.byCortex.get('bob/plot'))).toEqual(['stranger.html']);
  });

  it('a shipped cortex called by system/<name>, and one kept under its owner\'s name called by the short one', async () => {
    const idx = await dependencyIndex(storage);
    expect(files(idx.byCortex.get('shipped'))).toEqual(['system.html']);
    expect(files(idx.byCortex.get('bob/tools'))).toEqual(['only-holder.html', 'own.html']);
  });

  it('a short name two accounts keep reaches the first of them, so that one counts it', async () => {
    const idx = await dependencyIndex(storage);
    expect(files(idx.byCortex.get('alice/twice'))).toEqual(['ambiguous.html']);
    expect(idx.byCortex.has('bob/twice')).toBe(false);
    expect(idx.byCortex.has('twice')).toBe(false);
  });

  it('a bare name its holder gave up is not the same-named cortex the app\'s owner installs later, as the lib route answers', async () => {
    await storage.recordReleasedComponentName({ kind: 'cortex', name: 'gone', holder: 'alice', releasedAt: now } as never);
    await cortex('carol/gone', 'carol');
    await app('carol', 'left.html', lib('gone'));
    const idx = await dependencyIndex(storage);
    expect(idx.byCortex.has('carol/gone')).toBe(false);
    expect(files(idx.byCortex.get('gone'))).toEqual(['left.html']);
  });

  it('an extension called by its full name counts too', async () => {
    const idx = await dependencyIndex(storage);
    expect(files(idx.byExtension.get('weather'))).toEqual(['full.html', 'short.html']);
  });

  it('usersOf answers the same for either name', async () => {
    expect(files(await usersOf(storage, 'cortex', 'alice/plot'))).toEqual(['both.html', 'full.html', 'short.html']);
    expect(files(await usersOf(storage, 'cortex', 'plot'))).toEqual(['both.html', 'full.html', 'short.html']);
    expect(files(await usersOf(storage, 'extension', 'alice/weather'))).toEqual(['full.html', 'short.html']);
  });

  it('dependentsOf keeps answering by the address as written, which the name-release rules ask', async () => {
    expect(files(await dependentsOf(storage, 'cortex', 'alice/plot'))).toEqual(['both.html', 'full.html']);
  });
});
