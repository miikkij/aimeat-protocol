/**
 * @file find-record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Finds one record of a workspace, its draft or its published version.
 * @structure findWorkspaceRecord
 * @usage import { findWorkspaceRecord } from './find-record.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from workspace/write.ts unchanged (folder boundaries, phase 4).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { fresherRec } from './record-helpers.js';

/**
 * The freshest existing record at an EXACT key, whichever identity owns it.
 *
 * Memory is keyed by (ownerGaii, key), so a key ever written under two identities — a GHII and an
 * agent GAII — has duplicate copies. Every workspace read and write resolves across owners and
 * carries the freshest forward; {@link writeWorkspaceRecord} then collapses the rest.
 */
export async function findWorkspaceRecord(storage: Storage, key: string): Promise<MemoryRecord | null> {
    const { items } = await storage.listAllMemory({ prefix: key, limit: 20 });
    return items.filter(r => r.key === key).reduce<MemoryRecord | null>((best, r) => fresherRec(best, r), null);
}
