/**
 * @file src/tool-dispatch/tool-call-helpers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared types + input-coercion helpers for the connect-call REST tool definitions. Extracted from cli/connect/tool-call.ts to satisfy max-file-lines.
 * @version-history
 *   2027-01-02 -- editedText and editedTexts: an edit forwards "" and null, which clear a field; the edit
 *     tools read their fields with optionalString, kept the old value and answered success.
 *   2026-12-29 -- `waitMs` on a definition: how long its route allows, for the caller that reaches the tool
 *     through the serve daemon and does not see the route (security review portion 92, I-1).
 *   2026-12-25 -- inputError: an input a handler refuses itself answers INVALID_INPUT, as the node MCP does; it
 *     answered a sentence with no code.
 *   2026-12-14 -- optionalString, optionalNumber, optionalBoolean, optionalRecord and optionalArray refuse
 *     a given value of the wrong type (INVALID_INPUT) instead of reading it as left out, as the node
 *     MCP tools' schemas do (CLI ↔ MCP parity run).
 *   v1.2.0 -- 2026-10-08 -- withProvenanceFields(): ai_provenance and ai_provenance_id onto a write
 *     body, for the routes that record them (aiprov D5).
 *   v1.1.0 -- 2026-10-02 -- taskTodoPayload carries each todo's `effects` (spend, send_as_owner,
 *     delete): a plan that declares one waits for the owner's OK.
 *   v1.0.0 -- 2026-07-13 -- Extracted from tool-call.ts (max-file-lines)
 */
import type { ToolInputField } from '../tool-catalog/definitions.js';
import type { AimeatClient, ApiResponse } from './api-client.js';

export type JsonObject = Record<string, unknown>;

export interface ConnectCliToolDefinition {
    name: string;
    description?: string;
    input?: Record<string, ToolInputField>;
    /** Set only on a tool whose route is in ROUTE_WAIT_MS (services/ai/turn-timeout.ts), and from there. */
    waitMs?: number;
    handler: (ctx: ToolCallContext, input: JsonObject) => Promise<ApiResponse>;
}

export interface ToolCallContext {
    client: AimeatClient;
    config: { node_url: string; agent: string; owner: string };
    agentPath: string;
}

/**
 * The two parameters every paged list takes, declared once.
 *
 * A list tool that answers `total` and `has_more` is only usable if the caller can ask for the next
 * window, and each tool declaring its own pair is how their descriptions drift apart. Spread it into
 * an input map: `input: { ...PAGING_INPUT, search: … }`.
 */
export const PAGING_INPUT = {
    limit: { type: 'number' as const, description: 'How many to return (default 50, max 200).' },
    offset: { type: 'number' as const, description: 'How many to skip; with has_more this reads the whole set.' },
};

/** The same pair on the wire: `...paging(input)` inside a query object. */
export function paging(input: JsonObject): { limit?: number; offset?: number } {
    return { limit: optionalNumber(input, 'limit'), offset: optionalNumber(input, 'offset') };
}

/** The caller's input does not fit the tool: the code every surface answers for it, and what to change. */
export function inputError(message: string): Error {
    return new Error(message.startsWith('INVALID_INPUT: ') ? message : `INVALID_INPUT: ${message}`);
}

export function requiredString(input: JsonObject, key: string): string {
    const value = input[key];
    if (typeof value !== 'string' || value.trim() === '') throw inputError(`Missing required string field: ${key}`);
    return value;
}

/**
 * A value that is given (not undefined, not null) and has the wrong type is refused, never read as
 * left out: until 2026-12-14 the optional readers below answered `undefined` for it, so a call with
 * `owner_scope: "yes"` ran as if the field was absent and did less than it was asked, while the node
 * MCP tool refused the same input (the CLI ↔ MCP parity run, test/e2e-cli-mcp-parity.ts).
 */
function wrongType(key: string, expected: string, value: unknown): never {
    throw new Error(`INVALID_INPUT: ${key} must be ${expected}, not ${Array.isArray(value) ? 'an array' : typeof value}`);
}
const given = (value: unknown): boolean => value !== undefined && value !== null;

export function optionalString(input: JsonObject, key: string): string | undefined {
    const value = input[key];
    if (typeof value === 'string') return value.trim() !== '' ? value : undefined;
    if (given(value)) wrongType(key, 'text', value);
    return undefined;
}

/**
 * A text field of an EDIT, as the caller gave it: `""` and `null` are values that clear the field, and
 * only a field that is absent (`undefined`) keeps what is stored. optionalString is for a filter and for
 * a field whose empty value means "not given". An edit that reads its fields with optionalString loses
 * the clearing and still answers success. The route decides which fields may be empty.
 */
export function editedText(input: JsonObject, key: string): string | null | undefined {
    const value = input[key];
    if (value === undefined || value === null || typeof value === 'string') return value;
    return wrongType(key, 'text', value);
}

/** The named text fields of an edit, each only when the caller gave it (editedText). */
export function editedTexts(input: JsonObject, keys: readonly string[]): JsonObject {
    const body: JsonObject = {};
    for (const key of keys) {
        const value = editedText(input, key);
        if (value !== undefined) body[key] = value;
    }
    return body;
}

export function optionalNumber(input: JsonObject, key: string): number | undefined {
    const value = input[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
        if (value.trim() === '') return undefined;
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    if (given(value)) wrongType(key, 'a number', value);
    return undefined;
}

export function optionalBoolean(input: JsonObject, key: string): boolean | undefined {
    const value = input[key];
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (normalized === 'true') return true;
        if (normalized === 'false') return false;
        if (normalized === '') return undefined;
    }
    if (given(value)) wrongType(key, 'true or false', value);
    return undefined;
}

export function requiredValue(input: JsonObject, key: string): unknown {
    if (!(key in input)) throw inputError(`Missing required field: ${key}`);
    return input[key];
}

export function optionalRecord(input: JsonObject, key: string): JsonObject | undefined {
    const value = input[key];
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as JsonObject;
    if (given(value)) wrongType(key, 'an object', value);
    return undefined;
}

export function requiredRecord(input: JsonObject, key: string): JsonObject {
    const value = input[key];
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as JsonObject;
    if (typeof value === 'string') {
        const parsed = JSON.parse(value) as unknown;
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed as JsonObject;
    }
    throw inputError(`Missing required object field: ${key}`);
}

export function optionalArray(input: JsonObject, key: string): unknown[] | undefined {
    const value = input[key];
    if (Array.isArray(value)) return value;
    if (given(value)) wrongType(key, 'a list', value);
    return undefined;
}

export function requiredArray(input: JsonObject, key: string): unknown[] {
    const value = input[key];
    if (Array.isArray(value)) return value;
    throw inputError(`Missing required array field: ${key}`);
}

export function query(params: Record<string, string | number | boolean | undefined>): string {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) search.set(key, String(value));
    }
    const serialized = search.toString();
    return serialized ? `?${serialized}` : '';
}

// ── Workspace helpers (shared with the workspace_* shell handlers below) ──
export const wsRoot = (orgId: string, ws: string) => `organism.${orgId}.w.${ws}`;
/** Parse a possibly-JSON-stringified object param (value/manifest/schemas) back to an object. */
export function coerceObject(value: unknown): unknown {
    // eslint-disable-next-line aimeat/no-silent-catch -- leave as-is
    if (typeof value === 'string') { try { const p = JSON.parse(value) as unknown; if (p && typeof p === 'object') return p; } catch { /* leave as-is */ } }
    return value;
}
/** A draft value should be an object; tolerate a JSON-string, then stamp the instance id. */
export function stampValue(value: unknown, id: string): unknown {
    const v = coerceObject(value);
    return (v && typeof v === 'object' && !Array.isArray(v)) ? { ...(v as JsonObject), id } : v;
}
export function genDocId(): string {
    return 'doc-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}
export function genWsId(): string {
    return 'ws-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}

/**
 * A write body with the caller's `ai_provenance` and `ai_provenance_id` added, for a route that
 * records them itself (a `recorded-by-route` carrier in ai-provenance-carry.ts). The block goes as
 * the caller wrote it: the route validates it against the same schema the MCP tools register.
 */
export function withProvenanceFields(body: JsonObject, input: JsonObject): JsonObject {
    const declared = optionalRecord(input, 'ai_provenance');
    const declaredId = optionalString(input, 'ai_provenance_id');
    return { ...body, ...(declared ? { ai_provenance: declared } : {}), ...(declaredId ? { ai_provenance_id: declaredId } : {}) };
}

export function taskTodoPayload(input: JsonObject): JsonObject {
    const todos = optionalArray(input, 'todos') ?? [];
    return {
        todos: todos.map((rawTodo, index) => {
            const todo = typeof rawTodo === 'object' && rawTodo !== null ? rawTodo as JsonObject : {};
            const title = typeof todo.title === 'string' ? todo.title : `TODO ${index + 1}`;
            return {
                id: `todo-${index + 1}`,
                order: index + 1,
                title,
                description: typeof todo.description === 'string' ? todo.description : '',
                environment: 'agent',
                environment_reason: 'The connected agent can perform this step through AIMEAT tools.',
                verification: typeof todo.verification === 'string' ? todo.verification : '',
                estimate_minutes: typeof todo.estimate_minutes === 'number' ? todo.estimate_minutes : undefined,
                ...(Array.isArray(todo.effects) ? { effects: todo.effects.filter((e): e is string => typeof e === 'string') } : {}),
                status: 'pending',
            };
        }),
    };
}
