/**
 * @file services/datapackage/internal/stated-provenance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The provenance a publisher states of a version, taken field by field. The rest of the
 *   descriptor's `aimeat` block (the package id, the producer, the changes, the schema source, the
 *   parameters, the content and its history) is the service's own word, so a field of that name in
 *   the request's `provenance` is left out. The type of PublishInput.provenance says so to the
 *   compiler; a REST body has no type, so it is held here for every caller.
 * @structure statedProvenance
 * @usage const provenance = statedProvenance(input.provenance, { attribution, i18n });
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial: publishPackage spread the whole object into the block (security review
 *     portion 90, A-3).
 */
import type { PublishInput } from '../../datapackage-record/contract.js';

type Stated = NonNullable<PublishInput['provenance']>;

/** Every field a publisher may state. A field added to the type and not here is a type error. */
const STATED_FIELDS: Record<Exclude<keyof Stated, 'attribution' | 'i18n'>, true> = {
    sources: true, lineage: true, transformations: true, legalBasis: true, consentStatus: true,
    retention: true, license: true, supersedes: true, sourcesFetchedAt: true,
};

/** The stated fields that have a value, with the attribution and the words per language as the publish checked them. */
export function statedProvenance(stated: Stated | undefined, checked: Pick<Stated, 'attribution' | 'i18n'>): Stated {
    const own = (stated ?? {}) as Record<string, unknown>;
    return {
        ...Object.fromEntries(Object.keys(STATED_FIELDS).filter(k => own[k] !== undefined).map(k => [k, own[k]])),
        ...(checked.attribution?.trim() ? { attribution: checked.attribution.trim() } : {}),
        ...(checked.i18n ? { i18n: checked.i18n } : {}),
    };
}
