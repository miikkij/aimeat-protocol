/**
 * @file src/services/extension/owner-config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which config values of an installed extension the owner set, and how an in-place
 *   update keeps them.
 *
 *   WHY. An update built the new record's config from the new manifest alone. A secret the manifest
 *   gave no value and a host field were carried forward (secrets.ts, network-hosts.ts); every other
 *   value the owner had set with PATCH /v1/extensions/:name/config returned to the manifest's
 *   default, with no line in the answer. An owner who changed a value had to set it again after
 *   every update, and learned it from the extension behaving differently (the developer's decision,
 *   2026-12-01). A package update already kept the owner's values (mergeExtensionConfig).
 *
 *   HOW. The record keeps the names of the plain fields the owner set, under OWNER_SET_KEY. An
 *   update carries the installed value of each such field the new manifest still declares, and
 *   names the fields it kept and the ones the new manifest no longer declares. A value nobody set
 *   follows the manifest, so an author's changed default still reaches every install that kept the
 *   default.
 *
 *   A record with no mark is either one nobody configured or an install written before the mark
 *   existed. For it, the fields whose installed value differs from the kept snapshot of the
 *   installed version count as set by the owner: the snapshot holds the config as that version was
 *   deployed, and a config change does not rewrite it.
 *
 *   NOT CARRIED HERE: a secret field (prepareSecretConfigForWrite carries the ciphertext), a host
 *   field (carryHostFieldValues, with who set it), a key the node owns (`__…`, `$…`) and
 *   `emailPolicy`, which is held back from new code on purpose (email-policy-ask.ts).
 * @structure OWNER_SET_KEY · OWNER_SET_COMPLETE_KEY · ownerSetFields · ownerMarksComplete · markOwnerSet ·
 *   carriedConfigAnswer · carryOwnerConfig
 * @usage
 *   const carried = carryOwnerConfig(record.config, existing.config, snapshot?.config);
 *   record.config = carried.config;   // carried.kept, carried.dropped go into the answer
 * @version-history
 *   2026-12-29 — OWNER_SET_COMPLETE_KEY: the record of a package's extension says that its mark names every
 *     field the owner set, so the values without a mark are known to be the manifest's (security review
 *     portion 92, H-1).
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { getExtSecretKeys } from '../extension-record/secrets.js';
import { hostFieldsOf } from '../extension-record/network-hosts.js';
import { NODE_OWNED_CONFIG_KEYS } from './manifest.js';
import { stableStringify } from '../../utils/stable-json.js';

/** Where the record keeps the names of the plain config fields the owner set. */
export const OWNER_SET_KEY = '__ownerSet';

/**
 * True on the record of a package's extension whose mark names every field its owner set since the
 * install. A package part stored before 2026-12-29 has no such word: its install gave values without a
 * mark, so a mark there may name only what was set later.
 */
export const OWNER_SET_COMPLETE_KEY = '__ownerSetComplete';

/** Config keys the node keeps beside the declared fields. */
const RESERVED_KEY = /^__|^\$/;

type Config = Record<string, unknown> | undefined;

/** A field whose value this module carries: declared by the manifest, plain, and the owner's to set. */
function carriable(field: string, config: Config): boolean {
    if (RESERVED_KEY.test(field) || NODE_OWNED_CONFIG_KEYS.includes(field)) return false;
    if (getExtSecretKeys({ config: config ?? {} }).includes(field)) return false;
    return !hostFieldsOf(config).some(f => f.field === field);
}

/** The plain fields the record says the owner set. Empty when the record has no mark. */
export function ownerSetFields(config: Config): string[] {
    const raw = config?.[OWNER_SET_KEY];
    return Array.isArray(raw) ? raw.filter((f): f is string => typeof f === 'string') : [];
}

/** Does the record say that its mark names every field the owner set? */
export function ownerMarksComplete(config: Config): boolean {
    return config?.[OWNER_SET_COMPLETE_KEY] === true;
}

/**
 * `config` with `fields` added to the owner-set mark. Secret fields, host fields and node-owned
 * keys are left out: each has its own carry rule. Returns a new object.
 */
export function markOwnerSet(config: Record<string, unknown>, fields: string[]): Record<string, unknown> {
    const marked = new Set(ownerSetFields(config));
    for (const f of fields) if (carriable(f, config)) marked.add(f);
    return withMark(config, [...marked]);
}

/**
 * `config` with the mark naming `fields`, or with no mark when there is none to name. An empty mark
 * is never stored: a build nobody configured stays byte-identical to its manifest, so a redeploy of
 * the same manifest still reads as unchanged (lifecycle.ts recordSignature).
 */
function withMark(config: Record<string, unknown>, fields: string[]): Record<string, unknown> {
    const out = { ...config };
    if (fields.length) out[OWNER_SET_KEY] = [...fields].sort();
    else delete out[OWNER_SET_KEY];
    return out;
}

/**
 * The two lists as an install or update answer shows them, on REST, the ZIP upload and MCP alike:
 * `config_kept` (fields that kept the owner's value) and `config_dropped` (fields the owner had set
 * that the new manifest no longer declares). A list with nothing in it is left out.
 */
export function carriedConfigAnswer(written: { configKept?: string[]; configDropped?: string[] }): { config_kept?: string[]; config_dropped?: string[] } {
    return {
        ...(written.configKept?.length ? { config_kept: written.configKept } : {}),
        ...(written.configDropped?.length ? { config_dropped: written.configDropped } : {}),
    };
}

export interface OwnerConfigCarry {
    /** The new build's config with the owner's values and the mark. */
    config: Record<string, unknown>;
    /** Fields that kept the installed value. */
    kept: string[];
    /** Fields the owner had set that the new manifest no longer declares. */
    dropped: string[];
}

/**
 * A new build of an installed extension, with each field the owner set holding the installed value.
 *
 * `baseline` is the config of the kept snapshot of the installed version. It is read only when the
 * installed record has no mark (an install older than the mark).
 */
export function carryOwnerConfig(next: Config, previous: Config, baseline?: Config): OwnerConfigCarry {
    const out: Record<string, unknown> = { ...(next ?? {}) };
    const hasMark = Array.isArray(previous?.[OWNER_SET_KEY]);
    const candidates = hasMark
        ? ownerSetFields(previous)
        : baseline
            ? Object.keys(previous ?? {}).filter(k => k in baseline && stableStringify(previous?.[k]) !== stableStringify(baseline[k]))
            : [];
    const kept: string[] = [];
    const dropped: string[] = [];
    for (const field of candidates) {
        // Judged against both builds: a field that was plain and is now a secret or a host field
        // takes that field's own rule, and one that was a secret is a ciphertext, never a value.
        if (!carriable(field, previous) || !carriable(field, out)) continue;
        if (!previous || !(field in previous)) continue;
        if (field in out) { out[field] = previous[field]; kept.push(field); }
        else dropped.push(field);
    }
    // Every other value is now this manifest's, so a complete mark stays complete.
    if (ownerMarksComplete(previous)) out[OWNER_SET_COMPLETE_KEY] = true;
    return { config: withMark(out, kept), kept: kept.sort(), dropped: dropped.sort() };
}
