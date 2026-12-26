/**
 * @file src/services/capabilities/internal/redaction.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The redaction rules of a capability's call log: which value createCapability and
 *   updateCapability take as `redactedFields`, and how a logged input is redacted by them.
 *
 *   A rule is a dotted path that the capability's owner chooses, and it is applied to another
 *   person's input. The walk therefore reads and writes OWN properties only. Until 2026-12-22 it
 *   used the `in` operator, so `__proto__.<name>` reached the prototype every object of the process
 *   shares and replaced a method there with a string.
 * @structure
 *   - redactedFieldsRefusal: the sentence for a 400, or null when the value may be stored
 *   - redactInput: a copy of the input with the named fields blanked; `*` keeps a hash only
 * @usage const refusal = redactedFieldsRefusal(input.redactedFields);
 * @version-history
 *   v1.0.0, 2026-12-22, Moved out of record.ts; own properties only, and a checked list (secreview portion 33, F-139e704883).
 */
import { createHash } from 'node:crypto';

const MAX_REDACTED_FIELDS = 50;
const MAX_REDACTED_FIELD_LENGTH = 200;

/** Why `redactedFields` may not be stored as given, or null. Absent and null mean "no rules". */
export function redactedFieldsRefusal(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    const ok = Array.isArray(raw) && raw.length <= MAX_REDACTED_FIELDS
        && raw.every((f) => typeof f === 'string' && f.length > 0 && f.length <= MAX_REDACTED_FIELD_LENGTH);
    return ok ? null
        : `redactedFields must be a list of at most ${MAX_REDACTED_FIELDS} field names, each a string of 1 to ${MAX_REDACTED_FIELD_LENGTH} characters`;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

/**
 * Hide the fields the capability owner marked. `*` replaces the whole input with a hash, which still
 * proves two calls carried the same arguments without keeping either. A stored value of an older
 * node that is no list, and an entry that is no string, is ignored: the call is logged either way.
 */
export function redactInput(input: Record<string, unknown>, stored: unknown): Record<string, unknown> {
    const fields = Array.isArray(stored) ? stored.filter((f): f is string => typeof f === 'string') : [];
    if (!fields.length) return input;
    if (fields.includes('*')) return { _redacted: true, _hash: createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0, 16) };
    const copy = JSON.parse(JSON.stringify(input)) as Record<string, unknown>;
    for (const field of fields) {
        const parts = field.split('.');
        const last = parts.pop() as string;
        let at: unknown = copy;
        for (const part of parts) at = isObject(at) && Object.hasOwn(at, part) ? at[part] : undefined;
        if (isObject(at) && Object.hasOwn(at, last)) at[last] = '[REDACTED]';
    }
    return copy;
}
