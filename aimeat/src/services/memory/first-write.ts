/**
 * @file src/services/memory/first-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The write of a record whose key no read shows, when another writer must not be written
 *   over: POST /v1/memory with a question to the owner, and PATCH. A key in the bin goes on at its next
 *   version and keeps its history, as setMemory gives a write that nobody is asked about; a key that
 *   holds nothing, or only an expired record, gets a new record. A caller that named version 0 asked for
 *   a new record and calls createMemoryIfAbsent itself.
 * @structure continueOrCreate
 * @usage const landed = await continueOrCreate(storage, record);   // null: another writer has the key
 * @version-history
 *   2026-12-27 — The flag count of the deleted record goes on, as in setMemory (security review portion 72/73, 72-3).
 *   2026-12-26 — The record names its flag count and origins, because a write that names neither keeps the row's (portion 72).
 *   v1.0.0 — 2026-12-25 — Moved out of write.ts so that PATCH keeps the history as POST does (security
 *     review portion 59, F-a49a7a1ec5), and the record that comes back is not archived.
 */
import type { MemoryRecord, Storage } from '../../storage/interface.js';

/**
 * Store `record` under a key that no read shows, or answer null when another writer took the key. One
 * writer alone takes a row out of the bin, so a second one finds the key taken. In one transaction: a
 * failed write leaves the deleted record in the bin.
 */
export async function continueOrCreate(storage: Storage, record: MemoryRecord): Promise<MemoryRecord | null> {
    return storage.transaction(async () =>
        await storage.restoreMemory(record.ownerGaii, record.key, undefined, { unarchive: true })
            // The row is live again here: its flag count goes on, and a new record has no origins of the deleted one.
            ? storage.setMemory({ ...record, allowedOrigins: record.allowedOrigins })
            : storage.createMemoryIfAbsent(record));
}
