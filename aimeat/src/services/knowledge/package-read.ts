/**
 * @file src/services/knowledge/package-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One knowledge package of the caller's own account with its entries and their values:
 *   the read aimeat_knowledge_get and the knowledge resource made in their own handler
 *   (mcp/knowledge.ts), moved here unchanged so GET /v1/knowledge/:id/entries answers the same, and the
 *   CLI dispatch with it.
 *
 *   THE READ RULE. The manifest is the copy the one package rule picks of the account's own
 *   (package-copy.ts ownPackageCopy); the entries are the account's records under `packages/<id>/`
 *   across the owner's identities (appdev/kb.ts listOwnerScopeShown), as the classification reader shows
 *   them. A caller that does not read as the owner (services/owner-scope/scope-read.ts) sees the owner's and
 *   its siblings' entries only as the visibility rule admits, and `omitted` counts what was left out,
 *   so the answer names the permission that shows it.
 * @structure readOwnKnowledgePackage(deps, reader, caller, packageId) · knowledgePackageView(deps, packageId, found, omitted) ·
 *   packageNotFoundMessage(packageId, omitted)
 * @usage const { found, omitted } = await readOwnKnowledgePackage(deps, reader, caller, id);
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial: moved from mcp/knowledge.ts readPackage and the aimeat_knowledge_get
 *     answer (wish-cli-surface-lane-the-mcp-suites-run-through-the-cli-handlers).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import type { ContentReader } from '../classification/reader.js';
import { listOwnerScopeShown } from '../appdev/kb.js';
import { classificationWarningOf, presentMemory } from '../classification/present-memory.js';
import { ownPackageCopy } from '../knowledge-record/package-copy.js';
import { readsAsOwner, READ_AS_OWNER_NOTE } from '../owner-scope/scope-read.js';
import { readProvenanceMany } from '../ai/provenance-result.js';
import { presentKnowledgeManifest } from '../morsel/toll-morsels-names.js';

type Deps = { storage: Storage; config: AimeatConfig };
export interface OwnKnowledgePackage { manifest: MemoryRecord; entries: MemoryRecord[] }

/** `classificationWarning` of a record the reader showed with a warning, else nothing. */
export const warningOf = (record: object) => {
    const w = classificationWarningOf(record);
    return w ? { classificationWarning: w } : {};
};

/** What an answer adds when the visibility rule left records out. */
export const omittedNote = (omitted: number) => (omitted > 0 ? { omitted, note: READ_AS_OWNER_NOTE } : {});

/** The "not found" sentence, with the reason when the visibility rule left the package out. */
export const packageNotFoundMessage = (packageId: string, omitted: number) =>
    `Package not found: ${packageId}${omitted > 0 ? `. ${READ_AS_OWNER_NOTE}` : ''}`;

/**
 * The package `packageId` of the caller's account as `reader` may see it: null when no manifest is
 * shown, which is also the answer for a package that does not exist.
 */
export async function readOwnKnowledgePackage(
    deps: Deps, reader: ContentReader, caller: CallerContext, packageId: string,
): Promise<{ found: OwnKnowledgePackage | null; omitted: number }> {
    const manifestKey = `packages/${packageId}/manifest`;
    const omitted = { count: 0 };
    const view = { principal: caller.principal, readsAll: readsAsOwner(caller), onOmitted: (n: number) => { omitted.count += n; } };
    const records = await listOwnerScopeShown(deps.storage, deps.config, reader, { prefix: `packages/${packageId}/` }, view);
    const own = await ownPackageCopy(deps.storage, caller, manifestKey);
    const manifest = own.record ? await presentMemory(reader, own.record) : null;
    if (!manifest && own.omitted && omitted.count === 0) omitted.count = 1;
    return { found: manifest ? { manifest, entries: records.filter(e => e.key !== manifestKey) } : null, omitted: omitted.count };
}

/**
 * The answer of aimeat_knowledge_get: the manifest, and each entry with its value, tags, how it was
 * made (one provenance query for the whole package) and its classification warning.
 */
export async function knowledgePackageView(deps: Deps, packageId: string, found: OwnKnowledgePackage, omitted: number): Promise<Record<string, unknown>> {
    const { manifest, entries } = found;
    const provFor = await readProvenanceMany(deps.storage, deps.config, entries.map(e => e.aiProvenanceId));
    return {
        package_id: packageId,
        manifest: presentKnowledgeManifest(manifest.value),
        ...warningOf(manifest),
        entries: entries.map(e => ({
            key: e.key,
            visibility: e.visibility,
            value: e.value ?? null,
            tags: e.tags,
            ...provFor(e.aiProvenanceId),
            ...warningOf(e),
        })),
        ...omittedNote(omitted),
    };
}
