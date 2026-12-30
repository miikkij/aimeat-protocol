/**
 * @file src/services/knowledge/package-entry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Adding one entry to a knowledge package, once, for every surface that can add one.
 *
 *   WHY THIS FILE EXISTS. `aimeat_knowledge_contribute` did the work itself: it normalised the entry
 *   key, decided whether the content was JSON or a string, folded the `model:` tag, chose the
 *   visibility to inherit, and appended the manifest's index line. Under the rule in CLAUDE.md a
 *   tool declares its own name and parameters because the protocol requires that, and then calls the
 *   same service a route would. This file is that service.
 *
 *   WHAT THE AUDIT FOUND HERE. There is no REST twin, and the name is already taken: `POST
 *   /v1/knowledge/:id/contribute` is a DIFFERENT capability (share a whole package with an organism,
 *   `organism_id` required). So adding an entry to an existing package was reachable over MCP only,
 *   and the connector's proxy tool of the same name posts to that organism route with `entry_key` and
 *   `content` in the body, which that route answers 400 MISSING_FIELDS. Putting the work here is what
 *   lets a second door be a door rather than a third implementation.
 *
 *   THE MANIFEST IS A MEMORY RECORD TOO. The entry already went through services/memory/write.ts; the
 *   manifest did not. It was `storage.setMemory` straight from the tool, so the index line an agent
 *   appends carried no schema lock, no archive guard, no value-size or key ceiling, no byte budget,
 *   and nothing announced it. The knowledge views read the MANIFEST, so the one write the screen
 *   depends on was the one write with no event behind it.
 *
 *   One consequence to know about: the manifest now takes a provenance stamp naming the principal
 *   that appended the line, and the id it carried before is not inherited. That is the rule stated on
 *   `MemoryRecord.aiProvenanceId` — a new value is new content, and carrying the old id forward would
 *   make the record assert something about bytes that no longer exist. The previous behaviour left
 *   the import-time record attached to a manifest it no longer described.
 * @structure
 *   - KnowledgeEntryRef / KnowledgeManifestValue — the stored manifest shape, read by several surfaces
 *   - KnowledgePackageEntryInput / KnowledgePackageEntryResult — the contract
 *   - addKnowledgePackageEntry() — reserved-package guard, manifest lookup, entry write, index line
 * @usage
 *   const out = await addKnowledgePackageEntry({ storage, config }, caller, input);
 *   if (!out.ok) return renderRefusal(out);   // each door renders its own way
 * @version-history
 *   2026-12-30 — A manifest line without a text key is passed over, and a manifest whose entries are no list
 *     is told as `manifestWarning` (security review portion 98, V1-14).
 *   2026-12-29 — A manifest stored with sharing.morsel_price takes the new entry's line (node 5.0.0).
 *   2026-12-23 — The manifest's own record id is marked as the node's (declaredProvenanceIdFromNode), so it stays
 *     when the contributor may not declare provenance (security review portion 38).
 *   2026-12-13 — The memory:write-as-owner refusal hands an agent the address where its person allows it
 *     with one press, in place of the settings path.
 *   2026-12-13 — An agent finds the package to add to as aimeat_knowledge_list shows it: its own, else
 *     its owner's as the visibility rule shows it. With memory:write-as-owner the entry lands in the
 *     owner's package; without it the answer is 403 SCOPE_DENIED naming that permission, not "Package
 *     not found"; a sibling agent's package is 403 naming the holder (security review 2026-12-13, C2).
 *   v1.0.0 — 2026-08-11 — Initial (August 2026 audit step 8, unit: knowledge). The entry build, the
 *     reserved-package guard and the manifest index line move out of src/mcp/knowledge.ts, and the
 *     manifest write joins the entry write inside services/memory-write.ts.
 *   v1.0.1 — 2026-10-08 — The manifest rewrite keeps the manifest's provenance record (aiprov E10).
 *   v1.0.2 — 2026-10-19 — The manifest's index line is written with expectedVersion, and added to a
 *     fresh read of the manifest after a VERSION_CONFLICT (check:atomic-writes).
 */
import type { MemoryRecord } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { writeMemoryRecord, type MemoryWriteCaller, type MemoryWriteFanout } from '../memory/write.js';
import type { DeclaredProvenance } from '../ai-provenance/provenance.js';
import { PITFALL_PACKAGE_ID } from '../appdev/kb.js';
import { CAS_ATTEMPTS } from '../record-cas.js';
import { ownerScopeView } from '../owner-scope/scope-read.js';
import { hasWriteAsOwner } from '../record/write-target.js';
import { serviceAsk } from '../permission-ask.js';
import { manifestLines } from '../knowledge-record/manifest-read.js';
import { manifestWithTollName } from '../morsel/toll-morsels-names.js';
import { scopeIsCovered, READ_AS_OWNER_SCOPE, WRITE_AS_OWNER_SCOPE } from '../../utils/scope-coverage.js';
import { localAccountOf, ownerGhiiOf, isGEAI } from '../../utils/gaii.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';

/** An entry reference stored in a knowledge-package manifest's `entries` list. */
export interface KnowledgeEntryRef {
    key: string;
    title?: string;
    visibility?: string;
}

/** Shape of a stored knowledge-package manifest value (memory record `value`). */
export interface KnowledgeManifestValue {
    name?: string;
    content_type?: string;
    tags?: string[];
    sharing?: { catalog_listed?: boolean };
    entries?: KnowledgeEntryRef[];
    created?: string;
    updated?: string;
}

export interface KnowledgePackageEntryInput {
    packageId: string;
    /** Short name ("summary") or the full path; normalised to the full path here. */
    entryKey: string;
    /** The entry as a string. Stored as JSON when it parses as JSON, as the string when it does not. */
    content: string;
    /**
     * The LLM this knowledge came from, kept as a `model:` tag. It has meant that on the contribute
     * surface since long before provenance existed, so a caller that names it has said something
     * real, and it doubles as a fallback declaration when no explicit one arrives.
     */
    model?: string;
    declaredProvenance?: DeclaredProvenance;
    declaredProvenanceId?: string;
    /** Which road this came down, for the provenance record: 'mcp.knowledge_contribute', … */
    pipeline: string;
}

export type KnowledgePackageEntryResult =
    | {
        ok: true;
        /** The full path the entry landed on. */
        entryKey: string;
        record: MemoryRecord;
        /** True when the manifest gained an index line for this entry on this call. */
        manifestUpdated: boolean;
        /**
         * Set when the entry stored but its index line did not, because the manifest write was
         * refused (an archived package, a schema lock, a quota). The entry exists either way, so
         * this travels as a warning rather than turning a completed write into a refusal.
         */
        manifestWarning?: string;
    }
    | { ok: false; status: number; code: string; message: string };

type EntryRefusal = { ok: false; status: number; code: string; message: string };

/**
 * The package's manifest and the namespace that holds it, or null when this caller has no such
 * package. The caller's own namespace first. An agent whose own namespace has none then finds it as
 * aimeat_knowledge_list and aimeat_knowledge_get found it (services/appdev/kb.ts listOwnerScopeMemory):
 * its owner's copy before a sibling agent's, as the visibility rule shows it (ownerScopeView; a private
 * one only with memory:read-as-owner). A package the list showed answered "Package not found" here (C2,
 * security review 2026-12-13). Writing into the owner's package writes into the owner's records, which
 * asks memory:write-as-owner as every write into the owner's namespace does (services/record/write-target.ts);
 * without it the answer names that permission. A sibling agent's package is that agent's to add to.
 */
async function packageForEntry(
    deps: MemoryWriteFanout, caller: MemoryWriteCaller, manifestKey: string,
): Promise<{ ok: true; manifest: MemoryRecord; holder: string } | EntryRefusal | null> {
    const { storage } = deps;
    const own = await storage.getMemory(caller.targetGaii, manifestKey);
    if (own) return { ok: true, manifest: own, holder: caller.targetGaii };
    // Only an agent of this node writing into its own namespace looks further.
    const owner = localAccountOf(caller.principal);
    // An agent is told by its identity: a name with '#' that is not an ecosystem app's eco: name.
    if (!owner || caller.federated || !caller.principal.includes('#') || isGEAI(caller.principal)
        || caller.targetGaii !== caller.principal) return null;
    const ownerGhii = ownerGhiiOf(caller.principal);
    const order = [ownerGhii, ...(await loadOwnerAgents(storage, owner)).map(a => a.gaii).filter(g => g !== caller.principal)];
    const rows = (await storage.listMemoryForOwners(order, { prefix: manifestKey })).filter(r => r.key === manifestKey);
    const shown = ownerScopeView(rows, caller.principal, scopeIsCovered(caller.scopes, READ_AS_OWNER_SCOPE));
    const copy = order.map(g => shown.find(r => r.ownerGaii === g)).find((r): r is MemoryRecord => !!r);
    if (!copy) return null;
    if (copy.ownerGaii !== ownerGhii) {
        return {
            ok: false, status: 403, code: 'FORBIDDEN',
            message: `This package is held by another of your owner's agents (${copy.ownerGaii}). That agent, or your owner in person, adds entries to it.`,
        };
    }
    if (!hasWriteAsOwner(caller.scopes)) {
        // The address where the person allows it with one press (services/permission-ask.ts).
        const ask = serviceAsk(caller.principal, [WRITE_AS_OWNER_SCOPE], deps.config.baseUrl);
        return {
            ok: false, status: 403, code: 'SCOPE_DENIED',
            message: `This package is your owner's own. Adding an entry to it writes into your owner's records, which needs the "${WRITE_AS_OWNER_SCOPE}" permission. `
                + (ask ? ask.text : 'Your owner grants it per agent in Settings & Controls > Agents > the agent > permissions.'),
        };
    }
    return { ok: true, manifest: copy, holder: ownerGhii };
}

/**
 * Add one entry to a knowledge package: store the record, then make sure the manifest indexes it.
 *
 * The order is the one the capability has always used, and it matters. The reserved-package guard
 * and the manifest lookup answer before anything is written, so a caller aimed at the wrong package
 * changes nothing. The entry is written before the index line, so a refused write never leaves the
 * manifest pointing at a record that does not exist.
 */
export async function addKnowledgePackageEntry(
    deps: MemoryWriteFanout,
    caller: MemoryWriteCaller,
    input: KnowledgePackageEntryInput,
): Promise<KnowledgePackageEntryResult> {
    const { storage } = deps;

    // The appdev-pitfalls package is schema-reserved — its entries need model/category/severity
    // structure, so raw contributions are redirected to the dedicated tool.
    if (input.packageId === PITFALL_PACKAGE_ID) {
        return {
            ok: false, status: 400, code: 'RESERVED_PACKAGE',
            message: 'The appdev-pitfalls package is reserved — report pitfalls with aimeat_appdev_pitfall_report (model attribution is required there).',
        };
    }

    const manifestKey = `packages/${input.packageId}/manifest`;
    const located = await packageForEntry(deps, caller, manifestKey);
    if (!located) {
        return {
            ok: false, status: 404, code: 'NOT_FOUND',
            message: `Package not found: ${input.packageId}`,
        };
    }
    if (!located.ok) return located;
    const { manifest } = located;
    // The namespace the package is held in: the caller's own, or its owner's (packageForEntry).
    const writer: MemoryWriteCaller = { ...caller, targetGaii: located.holder };
    const readManifest = (): Promise<MemoryRecord | null> => storage.getMemory(writer.targetGaii, manifestKey);

    const fullEntryKey = input.entryKey.startsWith(`packages/${input.packageId}/`)
        ? input.entryKey
        : `packages/${input.packageId}/${input.entryKey}`;

    // JSON when it parses as JSON, the plain string when it does not. Callers send both.
    let value: unknown = input.content;
    // eslint-disable-next-line aimeat/no-silent-catch -- store as string
    try { value = JSON.parse(input.content); } catch { /* store as string */ }

    // An entry that already exists keeps its tags and its visibility: contributing new text to an
    // entry someone published is an edit, not a re-classification.
    const existing = await storage.getMemory(writer.targetGaii, fullEntryKey);
    const normModel = input.model?.trim().toLowerCase();
    const baseTags = existing?.tags ?? ['knowledge-entry'];
    const tags = normModel
        ? [...baseTags.filter(t => !t.startsWith('model:')), `model:${normModel}`]
        : baseTags;
    const visibility = existing?.visibility ?? 'owner';

    const written = await writeMemoryRecord(deps, writer, {
        key: fullEntryKey,
        value,
        visibility,
        tags,
        declaredProvenanceId: input.declaredProvenanceId,
        declaredProvenance: input.declaredProvenance
            ?? (input.model?.trim() ? { level: 'ai-generated', model: input.model.trim() } : undefined),
        pipeline: input.pipeline,
        ownerScoped: true,
    });
    if (!written.ok) return written;

    // The manifest's entries list is what the knowledge views and the export, clone and visibility
    // routes read. An entry with no index line is an entry nobody finds. The line is written on the
    // manifest's version, so an entry added at the same moment keeps its own line: on a conflict the
    // manifest is read again and the line added to that.
    const refused = (message: string): KnowledgePackageEntryResult => ({
        ok: true, entryKey: fullEntryKey, record: written.record, manifestUpdated: false, manifestWarning: message,
    });
    let current: MemoryRecord | null = manifest;
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
        if (!current) return refused(`NOT_FOUND: Package not found: ${input.packageId}`);
        const manifestValue = manifestWithTollName(structuredClone(current.value ?? {}) as KnowledgeManifestValue);
        const manifestEntries: KnowledgeEntryRef[] = manifestValue.entries ?? [];
        if (!Array.isArray(manifestEntries)) return refused('INVALID_INPUT: the entries of this package\'s manifest are not a list, so the new entry has no line there; write the manifest again with a list of entries');
        const alreadyIndexed = manifestLines(manifestValue).some(
            e => e.key === fullEntryKey || e.key === input.entryKey,
        );
        if (alreadyIndexed) return { ok: true, entryKey: fullEntryKey, record: written.record, manifestUpdated: false };
        manifestEntries.push({ key: fullEntryKey, title: input.entryKey, visibility: 'owner' });
        manifestValue.entries = manifestEntries;
        manifestValue.updated = new Date().toISOString();

        const indexed = await writeMemoryRecord(deps, writer, {
            key: manifestKey,
            value: manifestValue,
            visibility: current.visibility,
            tags: current.tags,
            ttlHours: current.ttlHours,
            ...(current.groupId ? { groupId: current.groupId } : {}),
            ...(current.workspaceRef ? { workspaceRef: current.workspaceRef } : {}),
            // An index line added is not new writing in the package: the record of how the package
            // was made stays on its manifest. Without this the rewrite dropped it, or replaced it with
            // a stamp about the contributor (aiprov E10).
            ...(current.aiProvenanceId ? { declaredProvenanceId: current.aiProvenanceId, declaredProvenanceIdFromNode: true } : {}),
            expectedVersion: current.version,
            pipeline: input.pipeline,
            ownerScoped: true,
        });
        if (!indexed.ok && indexed.code === 'VERSION_CONFLICT') {
            current = await readManifest();
            continue;
        }
        if (!indexed.ok) return refused(`${indexed.code}: ${indexed.message}`);
        // The knowledge routes emit this when a package changes. The entry's own write emits
        // 'memory' through memory-write; the manifest needs its own signal, and it fires AFTER the
        // write rather than before it, so a listener that re-reads immediately sees the index line.
        emitChange('knowledge');
        return { ok: true, entryKey: fullEntryKey, record: written.record, manifestUpdated: true };
    }
    return refused(`VERSION_CONFLICT: the manifest changed under every one of ${CAS_ATTEMPTS} attempts; add the entry again`);
}
