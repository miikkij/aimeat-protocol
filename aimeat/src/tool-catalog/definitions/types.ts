/**
 * @file types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Transport-neutral tool-contract metadata types (ToolCallerType, ToolVisibility,
 *   ToolInputField, AimeatToolDefinition) plus the shared `agentEverywhere` visibility constant.
 *   Consumed by definitions.ts and every extracted definitions/*.ts tool-group module.
 * @version-history
 *   2026-12-25 — scopeEnforcedFrom and ToolScopeEnforcedFrom are gone: every word of `scope` applies.
 *   v1.5.0 — 2026-12-25 — othersText: whether the answer can hold another account's text. Required.
 *   v1.4.0 — 2026-12-25 — scopeAlternatives: a tool whose actions ask different words is offered to the
 *     holder of any of them.
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   v1.3.0 — 2026-10-13 — scopeEnforcedFrom may name the release per word (ToolScopeEnforcedFrom), so a
 *     tool can defer a word it adds while the word it already had stays enforced.
 *   v1.2.0 — 2026-10-12 — connectorOnly: the visibility of a tool on both connector interfaces and not
 *     on the node MCP. Five such tools declared the node MCP, or declared the connector MCP off.
 *   v1.1.0 — 2026-10-05 — ToolInputField.zod: the exact schema of a field whose type the coarse
 *     metadata cannot state, read by zodShapeFor() (zod-shape.ts) for both MCP surfaces. A definition
 *     carries its `annotations`, `scope` and `surfaces`, which the three maps read (secaudit 2026-10, M3).
 *   v1.0.0 — 2026-07-13 — Extracted from definitions.ts (pure extraction; no behavior change).
 */
import type { z } from 'zod';
import type { ToolAnnotations } from '@modelcontextprotocol/server';
import type { OthersTextClass } from '../others-text.js';

export type ToolCallerType = 'agent' | 'owner' | 'operator' | 'public';

/** One word, or every word of a list: a tool whose route asks for several asks for all of them. */
export type ToolScope = string | readonly string[];

/** The v2 MCP surfaces (../surfaces.ts). */
export type SurfaceRole = 'appdev' | 'agent' | 'service' | 'admin' | 'commerce' | 'primitives' | 'chat' | 'full';

export interface ToolVisibility {
    publicMcp: boolean;
    connectorMcp: boolean;
    cliFallback: boolean;
}

export interface ToolInputField {
    type: 'string' | 'number' | 'boolean' | 'array' | 'object' | 'unknown';
    required?: boolean;
    description: string;
    enum?: readonly string[];
    /**
     * The exact schema, when `type` and `enum` cannot state it: lengths, bounds, item types, nested
     * objects, unions, defaults. Without `.optional()` and without `.describe()`: zodShapeFor() adds
     * both from `required` and `description`. `type` stays the coarse label the CLI listing shows.
     */
    zod?: z.ZodType;
}

export interface AimeatToolDefinition {
    name: string;
    description: string;
    caller: ToolCallerType;
    /**
     * Whether the tool's answer can hold text that another account wrote, which decides the notice the
     * answer carries (../others-text.ts names the four classes). `named` only when every item names its
     * account in a field the node writes: a name the other account typed itself proves nothing.
     */
    othersText: OthersTextClass;
    visibility: ToolVisibility;
    input: Record<string, ToolInputField>;
    /** F5: tool accepts a `response_format` ('concise' | 'detailed') input parameter. */
    supportsResponseFormat?: boolean;
    /**
     * F5: fields kept when `response_format` is 'concise'. Applied by shape.ts:shapeResponse()
     * to the tool's high-signal return payload (array items or a single object). When absent,
     * 'concise' is a no-op. Keys must match the handler's snake_case return fields.
     */
    conciseFields?: readonly string[];
    /**
     * F5: for list tools whose connector REST payload wraps the array under a key
     * (e.g. { items: [...] }, { actions: [...] }), the wrapper key. Lets one catalog entry shape
     * both the server's bare array and the connector's wrapped object. Omit for bare-array or
     * single-record tools.
     */
    concisePath?: string;
    /**
     * The MCP annotations both surfaces register (title, read-only, destructive, idempotent, open
     * world). Read by annotationsFor() (src/mcp/annotations.ts); every registered tool has them.
     */
    annotations?: ToolAnnotations;
    /**
     * The scope word an agent needs, or every word of a list, the same as the REST route asks
     * (../scopes.ts TOOL_SCOPES). Absent: the tool needs no word, or is listed in scope-exempt-tools.ts.
     */
    scope?: ToolScope;
    /**
     * Words that also offer the tool, each on its own, when its actions ask different words: a tool
     * that reads on one word and writes on another is offered to the holder of either. The handler
     * then asks the word of the action it was called with. Read by missingScopesForTool (../scopes.ts).
     */
    scopeAlternatives?: readonly string[];
    /**
     * The v2 surfaces that carry the tool, besides `full` (../surfaces.ts MCP_SURFACES). `full`
     * carries every catalog tool not in V2_EXCLUDED.
     */
    surfaces?: readonly SurfaceRole[];
}

export const agentEverywhere: ToolVisibility = {
    publicMcp: true,
    connectorMcp: true,
    cliFallback: true,
};

/**
 * On both `aimeat connect serve` interfaces and not on the node MCP (the tools in V2_EXCLUDED,
 * ../surfaces.ts, which gives the reason for each). The three flags say what is registered, and
 * `pnpm check:mcp-tools` holds them to it in both directions.
 */
export const connectorOnly: ToolVisibility = {
    publicMcp: false,
    connectorMcp: true,
    cliFallback: true,
};
