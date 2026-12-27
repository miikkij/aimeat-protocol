/**
 * @file src/services/knowledge-record/manifest-entry-values.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Takes the inline `value` off the entry lines of a stored knowledge package manifest,
 *   once per node for every manifest already stored, and again for a manifest put back from the bin.
 *
 *   WHY. Until 2026-11-28 the import (services/knowledge/package-import.ts) left each inline entry
 *   value on its line in the stored manifest, and an older clone copied the lines with their values. The
 *   manifest record is read by the package's whole audience, so every raw read of it (GET
 *   /v1/memory/<owner>/packages/<id>/manifest, the bulk reads, search) handed out the content of entries
 *   kept private (secaudit2026nov26 F4). The import, the schema and the knowledge reads stopped that for
 *   new data; this step removes the values from the records stored before.
 *
 *   THE EVIDENCE. Since 2026-03-10 the import copied each inline value into the entry's own record
 *   (the record at the line's key, under packages/<id>/ when the key was short) unless entry_data gave
 *   that entry its content, so the entry record holds the entry's content and the line value is a copy.
 *   For each line with a value:
 *     - the entry record exists with content: it is the entry's content (what every read shows), and
 *       the line value is removed;
 *     - the entry record exists empty (`{}`, the import's default when it found no content, as an import
 *       before 2026-03-10 stored it): the line value is written into it, then removed from the line;
 *     - no entry record: one is written with the line value at the entry's own visibility
 *       (entryRecordVisibility; an organism line is 'owner', a level memory does not take is 'private'),
 *       then the value is removed from the line;
 *     - a line without a key names no record, so its value stays and the run counts it.
 *   Nothing else in the manifest changes. The manifest and an entry record are written on their stored
 *   version (record-cas.ts), which keeps the flag count, the provenance and the archive state, and
 *   rebuilds the search text on both backends.
 *
 *   THE BIN. A manifest in the bin keeps its values, because a deleted row is never written; a restore
 *   (services/memory-bin/bin.ts) calls moveManifestEntryValues on the record it put back.
 *
 *   WHERE. The step's record is `migrations.secaudit2026nov26.knowledge-manifest-entry-values` under
 *   `system@<nodeId>`: { at, manifests, moved, filled, created, unplaced }. It runs before the node
 *   serves (server-bootstrap/once-only-keep-steps.ts).
 * @structure MANIFEST_ENTRY_VALUES_STEP_KEY · hasInlineEntryValue · moveManifestEntryValues ·
 *   moveManifestEntryValuesOnce
 * @usage
 *   await moveManifestEntryValuesOnce(storage, config);              // once-only-keep-steps.ts
 *   await moveManifestEntryValues(storage, ownerGaii, manifestKey);   // after a restore from the bin
 * @version-history
 *   v1.0.1 — 2026-12-26 — A package deleted while the step runs gets no entry record (security review
 *     portion 77).
 *   2026-12-25 — The key scan pages by the last row read (security review portion 59, F-bc9dc1a667).
 *   v1.0.0 — 2026-11-28 — Initial (secaudit2026nov26 F4, the records stored before the fix).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { entryRecordVisibility } from './audience.js';

/** The record under `system@<nodeId>` that says the step has run. */
export const MANIFEST_ENTRY_VALUES_STEP_KEY = 'migrations.secaudit2026nov26.knowledge-manifest-entry-values';

const MANIFEST_KEY = /^packages\/([^/]+)\/manifest$/;
const SCAN_PAGE = 1000;
/** The memory levels an entry record created here may take; anything else is stored 'private'. */
const ENTRY_LEVELS = new Set<MemoryRecord['visibility']>(['private', 'owner', 'members', 'public']);

/** What one manifest's run did. */
export interface ManifestEntryValuesOutcome {
    /** Lines whose value was removed. */
    moved: number;
    /** Empty entry records the line value was written into. */
    filled: number;
    /** Entry records written because none existed. */
    created: number;
    /** Lines with a value and no key, left as they are. */
    unplaced: number;
}

type Line = Record<string, unknown>;

function isObject(v: unknown): v is Record<string, unknown> {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Empty content: what the import stored when it found none (`{}`), or nothing at all. */
function isEmptyContent(v: unknown): boolean {
    if (v === null || v === undefined || v === '') return true;
    if (Array.isArray(v)) return v.length === 0;
    return isObject(v) && Object.keys(v).length === 0;
}

/** A knowledge package manifest record (its value's type or its tag); a data package is not one. */
function isKnowledgeManifest(rec: Pick<MemoryRecord, 'key' | 'value' | 'tags'>): boolean {
    if (!MANIFEST_KEY.test(rec.key)) return false;
    const tags = rec.tags ?? [];
    return (isObject(rec.value) && rec.value.type === 'knowledge-package')
        || (tags.includes('knowledge-package') && !tags.includes('data-package'));
}

/** True when a manifest value has an entry line that carries a `value`. */
export function hasInlineEntryValue(manifest: unknown): boolean {
    return isObject(manifest) && Array.isArray(manifest.entries)
        && manifest.entries.some(e => isObject(e) && 'value' in e);
}

/** The key of the record a line names: under the package when the key is short (services/knowledge/sharing.ts knowledgeEntryKey). */
function entryKeyOf(packageId: string, key: unknown): string | null {
    if (typeof key !== 'string' || !key) return null;
    return key.startsWith('packages/') ? key : `packages/${packageId}/${key}`;
}

function levelOf(visibility: unknown): MemoryRecord['visibility'] {
    const level = typeof visibility === 'string' ? entryRecordVisibility(visibility) : 'private';
    return ENTRY_LEVELS.has(level) ? level : 'private';
}

/**
 * Move the inline values of one stored manifest into its entry records and take them off its lines.
 * Does nothing for a record that is not a knowledge package manifest or carries no inline value.
 * Throws when a read or a write fails; what was written stays written, and a second run finishes it.
 */
export async function moveManifestEntryValues(storage: Storage, ownerGaii: string, manifestKey: string): Promise<ManifestEntryValuesOutcome> {
    const out: ManifestEntryValuesOutcome = { moved: 0, filled: 0, created: 0, unplaced: 0 };
    const packageId = MANIFEST_KEY.exec(manifestKey)?.[1];
    const rec = packageId ? await storage.getMemory(ownerGaii, manifestKey) : null;
    if (!packageId || !rec || !isKnowledgeManifest(rec) || !hasInlineEntryValue(rec.value)) return out;
    const manifest = rec.value as { content_type?: unknown; tags?: unknown; entries: unknown[] };
    const entryTags = ['knowledge-entry',
        ...(typeof manifest.content_type === 'string' ? [manifest.content_type] : []),
        ...(Array.isArray(manifest.tags) ? manifest.tags.filter((t): t is string => typeof t === 'string') : [])];

    // The lines whose content now has a home in an entry record, by the line's own key.
    const placed = new Set<unknown>();
    const created: MemoryRecord[] = [];
    for (const line of manifest.entries) {
        if (!isObject(line) || !('value' in line)) continue;
        const entryKey = entryKeyOf(packageId, line.key);
        if (!entryKey) { out.unplaced++; continue; }
        const content = line.value;
        const entry = await storage.getMemory(ownerGaii, entryKey);
        if (!entry) {
            const now = new Date().toISOString();
            const written = await storage.createMemoryIfAbsent({
                key: entryKey, ownerGaii, value: content, visibility: levelOf(line.visibility), tags: entryTags,
                ttlHours: null, version: 1, createdAt: now, updatedAt: now,
            });
            // Another writer created the record meanwhile: its content stands, as for an existing record.
            if (written) created.push(written);
        } else if (isEmptyContent(entry.value) && !isEmptyContent(content)) {
            const filled = await updateMemoryRecord(storage, ownerGaii, entryKey,
                r => (r && isEmptyContent(r.value) ? { value: content } : UNCHANGED));
            if (filled) out.filled++;
        }
        placed.add(line.key);
    }
    if (placed.size === 0) return out;

    let packageGone = false;
    await updateMemoryRecord(storage, ownerGaii, manifestKey, r => {
        packageGone = !r;
        if (!r || !isObject(r.value) || !Array.isArray(r.value.entries)) return UNCHANGED;
        let moved = 0;
        const entries = r.value.entries.map(e => {
            if (!isObject(e) || !('value' in e) || !placed.has(e.key)) return e;
            const kept: Line = { ...e };
            delete kept.value;
            moved++;
            return kept;
        });
        out.moved = moved;
        return moved ? { value: { ...r.value, entries } } : UNCHANGED;
    });
    // The package was deleted after its lines were read, so the delete did not see the records made here.
    // Each one goes, unless somebody wrote it since.
    if (packageGone) {
        for (const r of created) await storage.deleteMemoryIfVersion(ownerGaii, r.key, r.version);
    } else {
        out.created = created.length;
    }
    return out;
}

/**
 * Move the inline entry values of every stored knowledge manifest, once per node. Throws when a read
 * or a write fails, and then leaves no record, so the next start tries again; a manifest finished by
 * a failed run stays finished.
 */
export async function moveManifestEntryValuesOnce(
    storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ ran: boolean; manifests?: number } & Partial<ManifestEntryValuesOutcome>> {
    const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, MANIFEST_ENTRY_VALUES_STEP_KEY);
    if (!claim) return { ran: false };
    try {
        // Every manifest first, by a value-free key scan, so the entry records this step writes under
        // packages/ do not move the scan's window.
        const found: Array<{ ownerGaii: string; key: string }> = [];
        for (let after: { key: string; ownerGaii: string } | undefined; ;) {
            const { items } = await storage.listAllMemoryMeta({ prefix: 'packages/', limit: SCAN_PAGE, after, excludeVersionRows: true, archived: 'include' });
            for (const r of items) {
                if (MANIFEST_KEY.test(r.key) && !(r.tags ?? []).includes('data-package')) found.push({ ownerGaii: r.ownerGaii, key: r.key });
            }
            if (items.length < SCAN_PAGE) break;
            after = items.at(-1);
        }
        const total: ManifestEntryValuesOutcome = { moved: 0, filled: 0, created: 0, unplaced: 0 };
        let manifests = 0;
        for (const { ownerGaii, key } of found) {
            const one = await moveManifestEntryValues(storage, ownerGaii, key);
            if (one.moved || one.unplaced) manifests++;
            total.moved += one.moved; total.filled += one.filled; total.created += one.created; total.unplaced += one.unplaced;
        }
        await claim.finish({ at: new Date().toISOString(), manifests, ...total });
        if (manifests) logger.info('Knowledge manifests: inline entry values moved into their entry records', { manifests, ...total });
        return { ran: true, manifests, ...total };
    } catch (err) {
        await claim.release();
        throw err;
    }
}
