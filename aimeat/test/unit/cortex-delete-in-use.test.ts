/**
 * @file test/unit/cortex-delete-in-use.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description deleteCortex (services/cortex/lifecycle.ts), which DELETE /v1/cortex/:name and
 *   aimeat_cortex_delete both call, refuses 409 CORTEX_IN_USE while the dependency map records an
 *   app that loads the cortex: by its stored name, by its `<owner>/<name>` alias, or pinned to a
 *   version. The refusal names the apps the caller may see and counts the rest. `force: true`
 *   deletes anyway. Run against an in-memory SQLite storage.
 * @usage pnpm exec vitest run test/unit/cortex-delete-in-use.test.ts
 * @version-history
 *   2026-12-20 — Initial: a cortex that published apps still loaded was deleted without a question
 *     (plan of 2026-12-04, item 2).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, CortexExtensionRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { deleteCortex } from '../../src/services/cortex/lifecycle.js';
import { refreshAppDependencies } from '../../src/services/dependency-map.js';

const NODE_ID = 'cortex-in-use-node';
const config = { nodeId: NODE_ID, baseUrl: 'https://node.test' } as unknown as AimeatConfig;
const alice = { ownerName: 'alice', gaii: 'alice', identity: `alice@${NODE_ID}`, isOperator: false };
const past = new Date(Date.now() - 3_600_000).toISOString();

let storage: Storage;

async function installGrid(): Promise<void> {
  await storage.createCortexExtension({
    name: 'grid', namespace: 'alice', shortName: 'grid', apiVersion: 'v1', version: '1.0.0',
    description: 'grid', author: 'alice', tags: [], labels: {}, status: 'inactive', visibility: 'public',
    installedAt: past, installedBy: 'alice', manifest: 'kind: Extension',
    components: [{ type: 'lib', name: 'grid', filename: 'grid.js' }] as unknown as CortexExtensionRecord['components'],
    activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: ['grid.js'] },
  } as unknown as CortexExtensionRecord);
  await storage.setCortexLibFile('grid', 'grid.js', 'window.grid = 1;');
}

/** A published app of `owner` whose page loads `src`, with its dependency edges read from the page. */
async function publishApp(owner: string, filename: string, src: string): Promise<void> {
  const data = Buffer.from(`<html><body><script src="${src}"></script></body></html>`);
  await storage.createApp({
    ownerGaii: `${owner}@${NODE_ID}`, ownerName: owner, filename, versionNumber: 1,
    manifest: { name: filename.replace('.html', ''), description: 'd', version: '1.0.0', author: owner, category: 'tool', tags: [] } as never,
    mimeType: 'text/html', size: data.length, data, createdAt: past,
  });
  await refreshAppDependencies(storage, { ownerName: owner, filename, versionNumber: 1, mimeType: 'text/html', data });
}

/** Only the dependency edge, with no app the caller can list: counted, never named. */
async function unseenApp(owner: string, filename: string, src: string): Promise<void> {
  const data = Buffer.from(`<script src="${src}"></script>`);
  await refreshAppDependencies(storage, { ownerName: owner, filename, versionNumber: 1, mimeType: 'text/html', data });
}

beforeEach(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  await installGrid();
});

describe('deleteCortex while apps load the cortex', () => {
  it('refuses 409 CORTEX_IN_USE, names the app the caller may see, counts the hidden one, and deletes nothing', async () => {
    await publishApp('bob', 'shop.html', '/v1/cortex/grid/libs/grid.js');
    await unseenApp('carol', 'secret.html', '/v1/cortex/grid@1.0.0/libs/grid.js');

    const out = await deleteCortex({ storage, config }, alice, 'grid');
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.refusal.status).toBe(409);
    expect(out.refusal.code).toBe('CORTEX_IN_USE');
    expect(out.refusal.message).toContain('bob/shop.html');
    expect(out.refusal.message).not.toContain('carol');
    expect(out.refusal.message).toContain('force');
    expect(out.refusal.details).toEqual({ apps: 2, app_names: ['bob/shop.html'] });
    // Read back: the record and its library file are still there.
    expect(await storage.getCortexExtension('grid')).not.toBeNull();
    expect(await storage.getCortexLibFile('grid', 'grid.js')).toBe('window.grid = 1;');
  });

  it('counts an app that loads the cortex by its owner alias and a pinned version', async () => {
    await publishApp('bob', 'pinned.html', '/v1/cortex/alice/grid@1.0.0/libs/grid.js');
    const out = await deleteCortex({ storage, config }, alice, 'grid');
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.refusal.code).toBe('CORTEX_IN_USE');
    expect(out.refusal.details).toEqual({ apps: 1, app_names: ['bob/pinned.html'] });
  });

  it('deletes with force: true, and the record is gone', async () => {
    await publishApp('bob', 'shop.html', '/v1/cortex/grid/libs/grid.js');
    const out = await deleteCortex({ storage, config }, alice, 'grid', { force: true });
    expect(out.ok).toBe(true);
    expect(await storage.getCortexExtension('grid')).toBeNull();
  });

  it('deletes a cortex no app loads without force', async () => {
    const out = await deleteCortex({ storage, config }, alice, 'grid');
    expect(out.ok).toBe(true);
    expect(await storage.getCortexExtension('grid')).toBeNull();
  });

  it('still answers 403 to another owner before it says who uses the cortex', async () => {
    await publishApp('bob', 'shop.html', '/v1/cortex/grid/libs/grid.js');
    const out = await deleteCortex({ storage, config }, { ...alice, ownerName: 'bob', gaii: 'bob', identity: `bob@${NODE_ID}` }, 'grid');
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.refusal.status).toBe(403);
  });
});
