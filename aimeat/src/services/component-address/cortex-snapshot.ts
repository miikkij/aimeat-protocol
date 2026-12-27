/**
 * @file src/services/component-address/cortex-snapshot.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Keeping one version of a cortex: the snapshot a pinned address
 *   (`/v1/cortex/<name>@<version>/libs/<file>`) serves, and the library files a cortex serves now.
 *   Moved unchanged out of services/component-address/versions.ts, which re-exports both, so the bundled
 *   cortex seeder can keep a version without importing versions.ts: versions.ts imports
 *   component-address/address.ts, which imports the seeder, and that import would be a run-time cycle.
 * @structure snapshotCortexVersion · servedCortexLibs
 * @usage
 *   await snapshotCortexVersion(storage, record, await servedCortexLibs(storage, record), createdBy);
 * @version-history
 *   2026-12-20 — Initial: moved unchanged from services/component-address/versions.ts.
 */
import type { Storage, CortexExtensionRecord } from '../../storage/interface.js';

/** Keep this cortex version: manifest, components and the library files as served. Never replaces. */
export async function snapshotCortexVersion(storage: Storage, record: CortexExtensionRecord, libs: Record<string, string>, createdBy: string): Promise<boolean> {
  return storage.saveComponentVersion({
    kind: 'cortex', name: record.name, version: record.version,
    snapshot: { version: record.version, manifest: record.manifest, components: record.components, libs },
    bytes: 0, createdAt: new Date().toISOString(), createdBy,
  });
}

/** The library files a cortex serves right now, read back from storage. */
export async function servedCortexLibs(storage: Storage, record: CortexExtensionRecord): Promise<Record<string, string>> {
  const libs: Record<string, string> = {};
  for (const comp of record.components) {
    if (comp.type !== 'lib') continue;
    const content = await storage.getCortexLibFile(record.name, comp.filename);
    if (content !== null) libs[comp.filename] = content;
  }
  return libs;
}
