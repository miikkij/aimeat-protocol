/**
 * @file src/services/knowledge/package-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writing the records of a new knowledge package (its manifest and its entries) through
 *   the shared memory writer, for the three routes that create one: the import (POST
 *   /v1/knowledge/import, aimeat_knowledge_create), the operator's import (POST
 *   /v1/admin/knowledge/import) and the clone (POST /v1/knowledge/:id/clone).
 *
 *   WHY THIS FILE EXISTS. The three wrote with storage.setMemory, so a package skipped what every other
 *   memory write answers to: the value-size and key ceilings, the byte budget, the archive guard, the
 *   flag counter of a record it replaced, and the live update. A 1.5 MB entry was stored where POST
 *   /v1/memory answers 413 (secaudit2026nov26 F1). Each record now goes through writeMemoryRecord
 *   (services/memory/write.ts), as addKnowledgePackageEntry (package-entry.ts) writes its entry.
 *
 *   THE WHOLE SET IS MEASURED FIRST. writeMemoryRecord measures one record at a time, so the fifth
 *   entry over the key ceiling would land after four were stored. The ceilings are asked once over
 *   every planned record before the first write (memoryCeilings), so a refused package leaves nothing
 *   behind.
 *
 *   A NEW PACKAGE IS NEW KEYS. The records are written with expectedVersion 0, so a key that already
 *   holds a record is refused rather than replaced.
 * @structure PackageRecord · writePackageRecords(deps, caller, records)
 * @usage
 *   const out = await writePackageRecords({ storage, config }, writer, [{ key, value, visibility, tags }, ...]);
 *   if (!out.ok) return out;
 * @version-history
 *   v1.0.1 — 2026-12-23 — A record may be a copy that carries its source's statement about AI
 *     (provenanceOfCopy; security review portion 38, C3).
 *   v1.0.0 — 2026-11-28 — Initial (secaudit2026nov26 F1).
 */
import type { MemoryRecord } from '../../storage/interface.js';
import { memoryCeilings } from '../memory/ceilings.js';
import { writeMemoryRecord, type MemoryWriteCaller, type MemoryWriteFanout, type MemoryWriteInput } from '../memory/write.js';

/** One record of the package, as writeMemoryRecord takes it, less what every record shares. */
export type PackageRecord = Pick<MemoryWriteInput, 'key' | 'value' | 'visibility' | 'tags' | 'declaredProvenance' | 'provenanceOfCopy'>;

export type PackageWriteResult =
    | { ok: true; records: MemoryRecord[] }
    | { ok: false; status: number; code: string; message: string; details?: unknown };

/**
 * Write a new package's records in order, after measuring the memory ceilings over all of them. A
 * refusal before the first write stores nothing; a refusal of a later record (a write racing this one)
 * returns that refusal and leaves the records already written.
 */
export async function writePackageRecords(
    deps: MemoryWriteFanout, caller: MemoryWriteCaller, records: PackageRecord[], pipeline: string,
    /** The permission the route already asked, when it is not memory:write (the operator's import: operator:admin). */
    authorisingScope?: string,
): Promise<PackageWriteResult> {
    const fresh = new Map<string, MemoryRecord | null>();
    for (const r of records) fresh.set(r.key, await deps.storage.getMemory(caller.targetGaii, r.key));
    const taken = records.find(r => fresh.get(r.key));
    if (taken) return { ok: false, status: 409, code: 'VERSION_CONFLICT', message: `The key "${taken.key}" already holds a record; a new package writes new keys only.` };
    const measured = await memoryCeilings(deps, caller.targetGaii, records.map(r => ({ key: r.key, value: r.value })), fresh);
    if (!measured.ok) return { ok: false, status: measured.refusal.status, code: measured.refusal.code, message: measured.refusal.message };

    const written: MemoryRecord[] = [];
    for (const r of records) {
        const out = await writeMemoryRecord(deps, caller, { ...r, ttlHours: null, expectedVersion: 0, ownerScoped: true, pipeline, ...(authorisingScope ? { authorisingScope } : {}) });
        if (!out.ok) return { ok: false, status: out.status, code: out.code, message: out.message, ...(out.details !== undefined ? { details: out.details } : {}) };
        written.push(out.record);
    }
    return { ok: true, records: written };
}
