/**
 * @file src/services/place/workspace-list.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workspaces an organism has, by its registry records. It stood in overview.ts, which
 *   reads the workspaces' content too; a module that needs only the list imports this file, and does not
 *   import the content reads with it.
 * @structure listWorkspaces(storage, orgId)
 * @usage for (const { id, name, archived } of await listWorkspaces(storage, orgId)) { … }
 * @version-history
 *   2026-12-30 — The registry is read through registryEntriesOf (security review portion 98, V3-4).
 *   v1.0.0 — 2026-12-23 — Moved here from overview.ts unchanged: overview.ts asks the content risk hold,
 *     and services/agent/ties.ts closed an import cycle through it (security review portion 41).
 */
import type { Storage } from '../../storage/interface.js';
import { registryEntriesOf } from './meta-read.js';

/** Read the organism's workspace registry, aggregated across every member's record (a workspace is
 *  registered under its creator's own GHII), deduped by id. */
export async function listWorkspaces(storage: Storage, orgId: string): Promise<Array<{ id: string; name?: string; archived: boolean }>> {
  const regKey = `organism.${orgId}.meta.workspaces`;
  // `include` so an archived organism's registry (cascade-archived with it) is still listable here.
  const { items } = await storage.listAllMemory({ prefix: regKey, limit: 1000, archived: 'include' });
  const seen = new Map<string, { id: string; name?: string; archived: boolean }>();
  for (const rec of items) {
    if (rec.key !== regKey) continue;
    for (const w of registryEntriesOf(rec.value)) if (!seen.has(w.id)) seen.set(w.id, { id: w.id, name: w.name, archived: w.archived === true });
  }
  return [...seen.values()];
}
