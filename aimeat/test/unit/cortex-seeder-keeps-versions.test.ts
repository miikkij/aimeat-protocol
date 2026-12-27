/**
 * @file test/unit/cortex-seeder-keeps-versions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bundled cortex seeder (services/cortex/seeder.ts) refreshes a shipped cortex in
 *   place when its bundled spec.version is newer. An app pinned to the version it replaces loads
 *   `/v1/cortex/<name>@<old>/libs/<file>`, so the seeder keeps the old version before it writes the
 *   new one, and keeps the new one too, so the next refresh has it. Run against an in-memory SQLite
 *   storage with the real bundled files.
 * @usage pnpm exec vitest run test/unit/cortex-seeder-keeps-versions.test.ts
 * @version-history
 *   2026-12-20 — Initial: a pinned address to the replaced version answered 404 after a refresh
 *     (plan of 2026-12-04, item 3).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, CortexExtensionRecord } from '../../src/storage/interface.js';
import { seedBundledCortexes } from '../../src/services/cortex/seeder.js';
import { resolveCortexLib } from '../../src/services/component-address/versions.js';

const NODE_ID = 'seeder-versions-node';
const SYSTEM = `system@${NODE_ID}`;
const NAME = 'aimeat-dag';
const FILE = 'aimeat-dag.js';
const bundledJs = readFileSync(fileURLToPath(new URL(`../../public/cortex-bundled/${FILE}`, import.meta.url)), 'utf-8');
const bundledVersion = /version:\s*"?([^"\s]+)"?/.exec(readFileSync(fileURLToPath(new URL(`../../public/cortex-bundled/${NAME}.yaml`, import.meta.url)), 'utf-8'))![1];

describe('seedBundledCortexes keeps the version it replaces', () => {
  it('serves the replaced version and the new one at their pinned addresses after a refresh', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    // The node as an earlier release left it: the shipped cortex at an older version, never kept.
    await storage.createCortexExtension({
      name: NAME, namespace: 'system', shortName: NAME, apiVersion: 'v1', version: '0.0.1',
      description: 'old', author: 'AIMEAT', tags: [], labels: {}, status: 'active', visibility: 'private',
      installedAt: new Date().toISOString(), installedBy: SYSTEM, manifest: 'kind: Extension',
      components: [{ type: 'lib', name: NAME, filename: FILE }] as unknown as CortexExtensionRecord['components'],
      activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [FILE] },
    } as unknown as CortexExtensionRecord);
    await storage.setCortexLibFile(NAME, FILE, 'window.oldDag = true;');

    await seedBundledCortexes(storage, SYSTEM, { nodeId: NODE_ID });

    // The bare address serves the new bundled code.
    const live = await resolveCortexLib(storage, NAME, FILE);
    expect(live.ok && live.content).toBe(bundledJs);
    // The pinned old version still serves the code an app was built against.
    const old = await resolveCortexLib(storage, `${NAME}@0.0.1`, FILE);
    expect(old).toMatchObject({ ok: true, content: 'window.oldDag = true;', pinned: '0.0.1' });
    // The new version is kept too, so the next refresh does not leave its pinned apps without it.
    expect((await storage.listComponentVersions('cortex', NAME)).map(v => v.version).sort()).toEqual(['0.0.1', bundledVersion].sort());
  });

  it('keeps the version a fresh install brings', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    await seedBundledCortexes(storage, SYSTEM, { nodeId: NODE_ID });
    expect((await storage.listComponentVersions('cortex', NAME)).map(v => v.version)).toEqual([bundledVersion]);
  });
});
