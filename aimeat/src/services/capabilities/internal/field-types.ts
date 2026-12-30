/**
 * @file src/services/capabilities/internal/field-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The type each field of a capability write has, asked by createCapability and
 *   updateCapability (record.ts) for REST and MCP alike. The types are the ones openapi.yaml gives on
 *   PUT /v1/capabilities/{id}. A value of another type went to the storage as it came, where a map
 *   under a text column fails, and a refusal that quoted it could fail as well.
 *
 *   `visibility`, `source`, `webhookUrl`, `cost`'s amount and `redactedFields` have checks of their own
 *   in record.ts, which name their field.
 * @structure capabilityFieldProblem(fields, stored?)
 * @usage const problem = capabilityFieldProblem(input); if (problem) return refuse(400, 'INVALID_INPUT', problem);
 * @version-history
 *   2026-12-30 — Initial (security review portion 98).
 */
import { isDeepStrictEqual } from 'node:util';
import type { CapabilityRecord } from '../../../storage/interface.js';
import { objectValue } from '../../../utils/stored-value.js';

interface FieldType { is: (value: unknown) => boolean; words: string; nullable?: true }

const TEXT: FieldType = { is: (v) => typeof v === 'string', words: 'a text' };
const MAP: FieldType = { is: (v) => objectValue(v) !== undefined, words: 'an object', nullable: true };
const LIST: FieldType = { is: Array.isArray, words: 'a list' };

const FIELD_TYPES = {
    id: TEXT, name: TEXT, summary: TEXT, status: TEXT, authRequired: TEXT,
    usage: TEXT, whenToUse: TEXT, whenNotToUse: TEXT,
    deprecationMessage: { ...TEXT, nullable: true }, replacedBy: { ...TEXT, nullable: true },
    callable: { is: (v) => typeof v === 'boolean', words: 'true or false' },
    inputSchema: MAP, outputSchema: MAP, cost: MAP,
    exports: { ...LIST, nullable: true }, examples: LIST, dependencies: LIST,
    trustRequired: { is: (v) => typeof v === 'number' && Number.isFinite(v), words: 'a number', nullable: true },
    tags: { is: (v) => Array.isArray(v) && v.every(tag => typeof tag === 'string'), words: 'a list of texts' },
} satisfies Record<string, FieldType>;

/**
 * The sentence a 400 answers with for the first field of another type, or null. Without `stored` it is a
 * create, where null is the same as leaving the field out. With `stored` it is an update: a value equal
 * to the stored one passes, so a client that sends the whole record back keeps working, and null is a
 * value only for a field that can hold it.
 */
export function capabilityFieldProblem(fields: object, stored?: CapabilityRecord): string | null {
    const given = fields as Record<string, unknown>;
    for (const [field, type] of Object.entries(FIELD_TYPES) as Array<[string, FieldType]>) {
        const value = given[field];
        if (value === undefined || type.is(value)) continue;
        if (value === null && (!stored || type.nullable)) continue;
        if (stored && isDeepStrictEqual(value, (stored as unknown as Record<string, unknown>)[field])) continue;
        return `${field} must be ${type.words}${type.nullable ? ' or null' : ''}, got ${value === null ? 'null' : Array.isArray(value) ? 'a list' : `a value of type ${typeof value}`}`;
    }
    return null;
}
