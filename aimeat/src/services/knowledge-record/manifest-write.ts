/**
 * @file src/services/knowledge-record/manifest-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A knowledge package manifest written as plain memory is checked against the manifest
 *   schema, the one POST /v1/knowledge/import and aimeat_knowledge_create apply.
 *
 *   WHY. A manifest is a memory record (`packages/{id}/manifest`), so aimeat_memory_write and
 *   POST /v1/memory could store one the import would refuse: no entries, a content type outside the
 *   list, no sharing block. The knowledge list, the catalogue and the export read such a record as a
 *   package all the same, and a reader then met a package with no name or no entries. The check now
 *   runs on the shared write (services/memory/write.ts) and on the bulk, patch and copy routes, so
 *   every memory surface refuses it as the import does, naming the first schema error. The answer is
 *   memory's own for a value its schema refuses, 422 SCHEMA_VALIDATION_FAILED (a schema lock answers
 *   it too); the import answers 400 SCHEMA_VALIDATION.
 *
 *   WHICH RECORD. The key alone does not say it: a data package's catalogue manifest has the same
 *   key shape. A record is a knowledge package manifest when its value says `type: knowledge-package`
 *   or its tags hold `knowledge-package`, which is what the knowledge list asks for.
 *
 *   WHAT STAYS WRITABLE. A manifest already stored that fails the schema stays writable, as an
 *   ODPS listing source already stored keeps publishing (services/exchange/odps-write.ts): adding an
 *   entry rewrites the manifest's index line through the same write, and a package an older node or
 *   an operator import stored must not lose that. Only a write that would turn a valid or absent
 *   manifest into an invalid one is refused. The stored record counts only when it was itself a
 *   knowledge package manifest: a plain record at the key gave the exemption to the next write, so two
 *   writes stored a broken manifest and the public catalogue answered 500 (secaudit2026nov26 F9).
 *
 *   WHO IT IS SHARED WITH. A manifest names its audience in `sharing.audience` and on each entry
 *   line, and `organism:<id>` there hands the package to that organism's members under its name. The
 *   import refuses an organism the writer is not in (services/publishing/audience-write.ts); a manifest written
 *   as plain memory is refused the same way by knowledgeManifestAudienceRefusal. An organism the stored
 *   manifest already named is not asked again, so a member who left can still edit their own package
 *   (secaudit2026nov26 F5).
 *
 *   WHAT THE OPERATOR DECIDED. An operator's delist or restrict of the writer's package holds over the
 *   write: knowledgeManifestAudienceRefusal answers 403 OPERATOR_REVIEW_LIMIT, with the review's reason,
 *   for an audience wider than the review allows (services/knowledge-record/review-reach.ts).
 * @structure isPackageManifestKey(key) · isKnowledgeManifestWrite(key, value, tags) ·
 *   knowledgeManifestWriteRefusal(key, value, tags, stored, storedTags) ·
 *   knowledgeManifestAudienceRefusal(storage, key, value, tags, writer, stored, storedTags)
 * @usage
 *   const refused = knowledgeManifestWriteRefusal(input.key, input.value, input.tags ?? existing?.tags, existing?.value, existing?.tags);
 *   if (refused) return refused;
 * @version-history
 *   2026-12-13 — knowledgeManifestAudienceRefusal also refuses an audience wider than the operator's
 *     standing delist or restrict of the writer's package allows, 403 OPERATOR_REVIEW_LIMIT (security
 *     review 2026-12-13, F-13edda7f8b). It takes the record's visibility (`level`), so under a restrict a
 *     write that raises the manifest record past private is refused the same way.
 *   v1.1.0 — 2026-11-28 — The stored-value exemption holds only for a stored knowledge package manifest
 *     (F9); knowledgeManifestAudienceRefusal asks the writer's membership of every organism the manifest
 *     newly names (F5) (secaudit2026nov26).
 *   v1.0.0 — 2026-11-25 — Initial (wish-tietopaketin-manifesti-tarkistetaan-muistin-kirjoituksessa-j).
 */
import type { Storage } from '../../storage/interface.js';
import type { AudienceAuth } from '../audience.js';
import { checkAudienceWrite } from '../publishing/audience-write.js';
import { KNOWLEDGE_PACKAGE_LEVELS, KNOWLEDGE_PACKAGE_SPELLING, KNOWLEDGE_ENTRY_LEVELS, packageAudienceOf } from './audience.js';
import { validateManifest } from './manifest-validator.js';
import { reviewLimitRefusal, type ManifestRecordLevel } from './review-reach.js';

const MANIFEST_KEY = /^packages\/[^/]+\/manifest$/;
const TAG = 'knowledge-package';

export interface KnowledgeManifestWriteRefusal {
    ok: false;
    status: 422;
    code: 'SCHEMA_VALIDATION_FAILED';
    message: string;
    details: unknown;
}

export interface KnowledgeManifestAudienceRefusal {
    ok: false;
    status: 400 | 403;
    code: 'INVALID_INPUT' | 'NOT_ORGANISM_MEMBER' | 'OPERATOR_REVIEW_LIMIT';
    message: string;
}

/** True for a package manifest's key, `packages/{id}/manifest`, whichever kind of package it is. */
export function isPackageManifestKey(key: string): boolean {
    return MANIFEST_KEY.test(key);
}

/** The value's `type`, when the value is an object. */
function typeOf(value: unknown): unknown {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as { type?: unknown }).type : undefined;
}

/** True when this write stores a knowledge package manifest. */
export function isKnowledgeManifestWrite(key: string, value: unknown, tags: readonly string[] | undefined): boolean {
    if (!isPackageManifestKey(key)) return false;
    return typeOf(value) === TAG || (tags ?? []).includes(TAG);
}

/** True when the stored record at the key was itself a knowledge package manifest (its type or its tag). */
function storedWasManifest(stored: unknown, storedTags: readonly string[] | undefined): boolean {
    return stored !== undefined && stored !== null && (typeOf(stored) === TAG || (storedTags ?? []).includes(TAG));
}

/**
 * The refusal for writing `value` as a knowledge package manifest the schema refuses, or null. Null
 * for any other key, for a valid manifest, and when the stored record was a knowledge package manifest
 * that already fails the schema. `storedTags` are the stored record's tags; without them only the
 * stored value's type says whether it was a manifest.
 */
export function knowledgeManifestWriteRefusal(
    key: string, value: unknown, tags: readonly string[] | undefined, stored: unknown, storedTags?: readonly string[],
): KnowledgeManifestWriteRefusal | null {
    if (!isKnowledgeManifestWrite(key, value, tags)) return null;
    if (validateManifest(value)) return null;
    const errors = validateManifest.errors;
    if (storedWasManifest(stored, storedTags) && !validateManifest(stored)) return null;
    const first = errors?.[0];
    const where = first ? `${first.instancePath || '(the manifest)'} ${first.message ?? ''}`.trim() : 'the manifest';
    return {
        ok: false, status: 422, code: 'SCHEMA_VALIDATION_FAILED',
        message: `This is a knowledge package manifest, and it does not match the manifest schema: ${where}. `
            + 'Create a package with aimeat_knowledge_create (POST /v1/knowledge/import), which builds a valid manifest, '
            + 'and add entries with aimeat_knowledge_contribute.',
        details: errors,
    };
}

/** Every `organism:<id>` audience a manifest value names: the package's own and each entry line's. */
export function manifestOrganismAudiences(value: unknown): { pkg: string[]; entries: string[] } {
    const v = (value && typeof value === 'object' ? value : {}) as { sharing?: { audience?: unknown }; entries?: unknown };
    const isOrg = (a: unknown): a is string => typeof a === 'string' && a.startsWith('organism:');
    const pkg = isOrg(v.sharing?.audience) ? [v.sharing!.audience as string] : [];
    const entries = Array.isArray(v.entries)
        ? [...new Set(v.entries.map(e => (e && typeof e === 'object' ? (e as { visibility?: unknown }).visibility : undefined)).filter(isOrg))]
        : [];
    return { pkg, entries };
}

/**
 * The refusal for a knowledge package manifest that names an organism its writer is not an active
 * member of (services/publishing/audience-write.ts, the import's check), or null. `writer` is the writer as
 * services/audience.ts reads it (an agent is also asked whether the organism admits it). An organism
 * the stored manifest already named is not asked again.
 */
export async function knowledgeManifestAudienceRefusal(
    storage: Storage, key: string, value: unknown, tags: readonly string[] | undefined,
    writer: AudienceAuth, stored: unknown, storedTags?: readonly string[],
    /** The record's visibility as the write leaves it and as it is stored, for the operator's restrict. */
    level?: ManifestRecordLevel,
): Promise<KnowledgeManifestAudienceRefusal | null> {
    if (!isKnowledgeManifestWrite(key, value, tags)) return null;
    const named = manifestOrganismAudiences(value);
    const before = storedWasManifest(stored, storedTags) ? manifestOrganismAudiences(stored) : { pkg: [], entries: [] };
    const kept = new Set([...before.pkg, ...before.entries]);
    const ask: Array<[string, typeof KNOWLEDGE_PACKAGE_LEVELS]> = [
        ...named.pkg.filter(a => !kept.has(a)).map(a => [a, KNOWLEDGE_PACKAGE_LEVELS] as [string, typeof KNOWLEDGE_PACKAGE_LEVELS]),
        ...named.entries.filter(a => !kept.has(a)).map(a => [a, KNOWLEDGE_ENTRY_LEVELS] as [string, typeof KNOWLEDGE_PACKAGE_LEVELS]),
    ];
    for (const [audience, levels] of ask) {
        const checked = await checkAudienceWrite(storage, audience, writer, levels, KNOWLEDGE_PACKAGE_SPELLING);
        if (!checked.ok) return { ok: false, status: checked.status, code: checked.code, message: checked.message };
    }
    // An operator's delist or restrict of the writer's package holds over this write: the sharing PATCH,
    // an approved publish request and every memory write of the manifest reach here (services/knowledge/
    // review-reach.ts; security review 2026-12-13, F-13edda7f8b). The writer is the namespace's account.
    return reviewLimitRefusal(storage, key, packageAudienceOf(value), writer.federated ? '' : String(writer.owner ?? ''), level);
}
