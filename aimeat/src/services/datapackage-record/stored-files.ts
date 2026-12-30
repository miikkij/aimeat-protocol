/**
 * @file src/services/datapackage-record/stored-files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one reader of a data package's two stored JSON files: the pointer `latest.json` and
 *   a version's `datapackage.json`.
 *
 *   WHY. The files lie in the owner's storage, and the generic storage routes write them too. A file
 *   whose `contentHash` is a number, or a descriptor without its `aimeat` block, threw in the first
 *   caller that used the field, and one package then stopped the DCAT feed and the data space catalogue
 *   for every reader (security review portion 98, V2-5, V2-6, V2-13). Here each field is taken in its
 *   own type: a wrong optional field reads as absent, and a file without its identity reads as
 *   unreadable (null), as a file that is no JSON always has.
 *
 *   A text keeps its whole length and a field this version does not know is kept, so a descriptor the
 *   service wrote reads back equal to its bytes. `contentHashOf` is still asked of the parsed file
 *   itself, never of what these functions answer (datapackage/internal/text-limits.ts).
 * @structure pointerValue · descriptorValue · parsePointer · parseDescriptor
 * @usage
 *   const pointer = parsePointer(file.data, latestKey(name));          // null: unreadable, and logged
 *   const d = parseDescriptor(file.data, descriptorKey(name, hash));
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { dateValue, listValue, numberValue, objectValue, oneOfValue, textValue, wholeValue } from '../../utils/stored-value.js';
import { logger } from '../../utils/logger.js';
import {
    CONTENT_KINDS, PACKAGE_NAME_RE, RESOURCE_NAME_RE, resourcePath,
    type AimeatBlock, type Descriptor, type DescriptorResource, type LatestPointer,
} from './contract.js';

type Read = (raw: unknown) => unknown;

const PRODUCER_KINDS: ReadonlyArray<AimeatBlock['producer']['kind']> = ['workflow', 'extension', 'agent', 'app', 'manual', 'dataproduct'];

/** A text of any length: what a file holds is bounded by the store, and a cut would change a version's words. */
const words = (raw: unknown): string | undefined => (typeof raw === 'string' ? raw : undefined);
const key = (raw: unknown): string | undefined => textValue(raw, INPUT_LIMITS.key);

/** `v` with each field named in `fields` taken by its reader; a field its reader does not take is left out, every other is kept. */
function typed(v: Record<string, unknown>, fields: Record<string, Read>): Record<string, unknown> {
    const out: Record<string, unknown> = { ...v };
    for (const [name, read] of Object.entries(fields)) {
        if (!(name in out)) continue;
        const value = read(out[name]);
        if (value === undefined) delete out[name];
        else out[name] = value;
    }
    return out;
}

/**
 * The entries of a list a publisher states: an object with its own fields typed, or a text as it is. A
 * publish takes both forms, and every reader of these lists takes a text for an entry without the fields.
 */
const statedOf = (fields: Record<string, Read>): Read => raw =>
    listValue(raw, Infinity, item => { const o = objectValue(item); return o ? typed(o, fields) : words(item); });
/** The texts of a list, whole. */
const wordsOf: Read = raw => listValue(raw, Infinity, words);

/* ── latest.json ───────────────────────────────────────────────────────────────────────────────── */

const failureOf: Read = raw => {
    const v = objectValue(raw);
    const at = dateValue(v?.at), message = words(v?.message);
    return v && at !== undefined && message !== undefined ? { ...v, at, message } : undefined;
};

const pointerProducerOf: Read = raw => {
    const v = objectValue(raw);
    const kind = oneOfValue(v?.kind, PRODUCER_KINDS);
    return v && kind ? { ...typed(v, { ref: key }), kind } : undefined;
};

const pointerScheduleOf: Read = raw => {
    const v = objectValue(raw);
    const cron = textValue(v?.cron, INPUT_LIMITS.id);
    return v && cron ? { ...typed(v, { timezone: r => textValue(r, INPUT_LIMITS.id) }), cron } : undefined;
};

const confirmationOf: Read = raw => {
    const v = objectValue(raw);
    return v && textValue(v.at, INPUT_LIMITS.id) && key(v.by) ? v : undefined;
};

/**
 * A stored pointer, or null when it is none. A pointer that carries only a recorded failure has an
 * empty `contentHash`. A `contentHash` that is there and is no text makes the pointer unreadable, so a
 * publish refuses to continue the chain on it (datapackage/store.ts readLatestPointer).
 */
export function pointerValue(raw: unknown): LatestPointer | null {
    const v = objectValue(raw);
    if (!v) return null;
    const contentHash = v.contentHash === undefined || v.contentHash === null || v.contentHash === '' ? '' : textValue(v.contentHash, INPUT_LIMITS.id);
    if (contentHash === undefined) return null;
    const out = typed(v, {
        updatedAt: dateValue,
        lastError: failureOf,
        producer: pointerProducerOf,
        schedule: pointerScheduleOf,
        // No audience reads as public, as on a pointer older than the field, so a wrong one is closed instead.
        visibility: r => key(r) ?? 'private',
        status: r => oneOfValue(r, ['withdrawn'] as const),
        withdrawnAt: r => textValue(r, INPUT_LIMITS.id),
        personalPublicConfirmed: confirmationOf,
        // The terms themselves are read by ./sale-terms-record.ts and exchange/datapackage.ts.
        exchange: objectValue,
    });
    return {
        ...out, packageId: key(v.packageId) ?? '', name: key(v.name) ?? '', contentHash,
        descriptorUrl: words(v.descriptorUrl) ?? '',
    } as LatestPointer;
}

/* ── datapackage.json ──────────────────────────────────────────────────────────────────────────── */

const schemaOf = (raw: unknown): DescriptorResource['schema'] => {
    const v = objectValue(raw) ?? {};
    const fields = listValue(v.fields, Infinity, item => {
        const f = objectValue(item);
        return f && typeof f.name === 'string' ? typed(f, { type: words, description: words }) : undefined;
    }) ?? [];
    return { ...typed(v, { primaryKey: wordsOf }), fields } as unknown as DescriptorResource['schema'];
};

const periodOf: Read = raw => {
    const v = objectValue(raw);
    return v && words(v.from) !== undefined && words(v.to) !== undefined && wholeValue(v.days) !== undefined ? v : undefined;
};

/** One table. Its name is an address segment and a publish holds it to RESOURCE_NAME_RE, so another name is no table. */
function resourceOf(raw: unknown): DescriptorResource | undefined {
    const v = objectValue(raw);
    if (!v || typeof v.name !== 'string' || !RESOURCE_NAME_RE.test(v.name)) return undefined;
    return {
        ...typed(v, { title: words, description: words, period: periodOf }),
        name: v.name, path: words(v.path) ?? resourcePath(v.name), schema: schemaOf(v.schema),
        rowCount: wholeValue(v.rowCount) ?? 0, bytes: wholeValue(v.bytes) ?? 0, hash: words(v.hash) ?? '',
    } as DescriptorResource;
}

const producerOf: Read = raw => {
    const v = objectValue(raw);
    const kind = oneOfValue(v?.kind, PRODUCER_KINDS);
    return v && kind ? { ...typed(v, { ref: key, schedule: r => textValue(r, INPUT_LIMITS.id) }), kind } : undefined;
};

const producedByOf: Read = raw => {
    const v = objectValue(raw);
    return v && key(v.gaii) ? typed(v, { run: words, at: words }) : undefined;
};

const contentOf: Read = raw => {
    const v = objectValue(raw);
    if (!v || !oneOfValue(v.kind, CONTENT_KINDS)) return undefined;
    return typed(v, {
        timeColumn: words,
        history: h => { const o = objectValue(h); return o && numberValue(o.keepMonths, 0) !== undefined && words(o.since) !== undefined ? o : undefined; },
    });
};

const retentionPolicyOf: Read = raw => {
    const v = objectValue(raw);
    return v && wholeValue(v.keep, 1) !== undefined && oneOfValue(v.unit, ['versions', 'months'] as const) ? v : undefined;
};

const languagesOf: Read = raw => {
    const v = objectValue(raw);
    if (!v) return undefined;
    return Object.fromEntries(Object.entries(v).flatMap(([lang, w]) => {
        const o = objectValue(w);
        return o ? [[lang, typed(o, { title: words, description: words, attribution: words })]] : [];
    }));
};

/** The fetch time per source, or the one time a publisher stated for all of them. */
const timesOf: Read = raw => {
    const v = objectValue(raw);
    return !v ? words(raw) : Object.fromEntries(Object.entries(v).filter(([, at]) => typeof at === 'string'));
};

/** A source's id: a producer may have stated a number, which reads as its digits. */
const sourceIdOf: Read = raw => (typeof raw === 'number' ? String(raw) : words(raw));

const BLOCK: Record<string, Read> = {
    producer: producerOf,
    producedBy: producedByOf,
    parameters: objectValue,
    sources: statedOf({ url: words, title: words, retrievedAt: words, role: words, kind: words, address: words, license: words, id: sourceIdOf }),
    sourcesFetchedAt: timesOf,
    lineage: statedOf({}),
    transformations: statedOf({ by: words, what: words }),
    legalBasis: words, consentStatus: words, retention: words, license: words, attribution: words,
    supersedes: words,
    retentionPolicy: retentionPolicyOf,
    i18n: languagesOf,
    content: contentOf,
    aiProvenanceId: words,
};

/**
 * A stored version descriptor, or null when it is none: a package name, a list of tables and an
 * `aimeat` block with the package id and the content hash are what every version has had since the
 * first one. The producer, the title, the licence and every other field may be missing.
 */
export function descriptorValue(raw: unknown): Descriptor | null {
    const v = objectValue(raw);
    const a = objectValue(v?.aimeat);
    if (!v || !a || typeof v.name !== 'string' || !PACKAGE_NAME_RE.test(v.name)) return null;
    const resources = listValue(v.resources, Infinity, resourceOf);
    const packageId = key(a.packageId), contentHash = textValue(a.contentHash, INPUT_LIMITS.id);
    if (!resources || !packageId || !contentHash) return null;
    return {
        ...typed(v, {
            title: words, description: words, keywords: wordsOf,
            licenses: r => listValue(r, Infinity, item => { const o = objectValue(item); return o && typeof o.name === 'string' ? typed(o, { path: words, title: words }) : undefined; }),
        }),
        resources, created: dateValue(v.created) ?? '',
        aimeat: {
            ...typed(a, BLOCK), packageId, contentHash, changes: words(a.changes) ?? '',
            schemaSource: oneOfValue(a.schemaSource, ['declared', 'inferred', 'mixed'] as const) ?? 'inferred',
        },
    } as unknown as Descriptor;
}

/* ── The files ─────────────────────────────────────────────────────────────────────────────────── */

function parsed<T>(data: Buffer, what: string, read: (raw: unknown) => T | null): T | null {
    let value: T | null = null;
    let error = 'a field that names the version is missing or has a wrong type';
    try {
        value = read(JSON.parse(data.toString('utf8')));
    } catch (err) {
        error = String(err);
    }
    if (!value) logger.warn('datapackage: a stored file is not readable', { what, error });
    return value;
}

/** The pointer in a stored `latest.json`, or null (logged) when it is not readable. */
export const parsePointer = (data: Buffer, what: string): LatestPointer | null => parsed(data, what, pointerValue);
/** The descriptor in a stored `datapackage.json`, or null (logged) when it is not readable. */
export const parseDescriptor = (data: Buffer, what: string): Descriptor | null => parsed(data, what, descriptorValue);
