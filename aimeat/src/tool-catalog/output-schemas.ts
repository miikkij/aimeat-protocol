/**
 * @file output-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared MCP outputSchema shapes (F4). Tools registered via mcp.registerTool() declare
 *   one of these so the result carries machine-readable `structuredContent` (validated by the SDK)
 *   alongside the human-readable text content. Fields are optional so the same schema validates both
 *   the full ('detailed') payload and the trimmed ('concise', response_format) projection.
 * @structure ZodRawShape objects passed as registerTool({ outputSchema }).
 * @usage
 *   import { memoryEntryOutput } from './output-schemas.js';
 *   mcp.registerTool('aimeat_memory_read', { description, inputSchema, outputSchema: memoryEntryOutput, annotations }, handler)
 * @version-history
 *   2026-12-24 — `node` on the memory read and list: the AIMEAT they came from, when the call named another one.
 *   v1.6.0 -- 2026-12-15 -- memoryListOutput declares omitted (records an owner_scope listing left out).
 *   v1.5.0 -- 2026-12-13 -- memoryEntryOutput declares pending_publish_request.
 *   v1.4.0 -- 2026-11-21 -- contentRiskOutput, and memoryEntryOutput declares content_risk and
 *     content_risk_warning (the content risk marks), or the schema would strip them.
 *   v1.3.0 -- 2026-10-19 -- agentProfileOutput declares `avatar` (nullable, loose) and `avatar_problem`
 *     (services/agent-avatar.ts), or the schema would strip them. agentsListOutput rows are loose already.
 *   v1.2.0 -- 2026-09-29 -- memoryEntryOutput declares classification_warning (TARGET-082 V4), or the
 *     schema would strip it.
 *   v1.1.0 -- 2026-08-01 -- TARGET-058 Phase 4: aiProvenanceOutput, declared here because an
 *     outputSchema STRIPS what it does not name — a read tool attaching provenance without declaring
 *     it would drop it silently, which is the exact loss this phase exists to prevent.
 *   v1.0.0 -- 2026-05-30 -- MCP audit Phase 4 (F4): output schemas for core read tools
 */
import { z } from 'zod';

/** A list-item record; loose by design so concise projections and varied fields still validate. */
const looseRecord = z.record(z.string(), z.unknown());

/**
 * TARGET-058: how a returned item was made. Declared here rather than inline because an outputSchema
 * STRIPS what it does not name — a tool that attaches provenance to a result and forgets to declare
 * it here would return nothing, silently, which is the loss this whole phase exists to prevent.
 *
 * `record` is loose on purpose: it is the `aimeat.provenance/v1` document, and a reader must branch
 * on its `spec` rather than on a shape pinned here. Re-declaring the record's fields in an MCP
 * output schema would be a second definition of the document, free to drift from the first.
 */
export const aiProvenanceOutput = z.object({
    id: z.string(),
    record: looseRecord,
    record_url: z.string(),
}).optional();

/** aimeat_wallet_balance */
export const walletBalanceOutput = {
    balance: z.number(),
    in_escrow: z.number().optional(),
    available: z.number().optional(),
};

/**
 * The content risk marks beside a read item. Declared loose here, so the tool list the chat surface
 * sends stays inside its budget (e2e-mcp-v2); the shape is the public contract openapi.yaml
 * components.schemas.ContentRisk states (services/content-risk/risk-types.ts ContentRisk).
 */
export const contentRiskOutput = looseRecord.optional();

/** aimeat_memory_read (single entry) */
export const memoryEntryOutput = {
    /** One line for the reading AI when the value carries risk marks and the reader's setting warns. */
    content_risk_warning: z.string().optional(),
    key: z.string(),
    value: z.unknown().optional(),
    visibility: z.string().optional(),
    tags: z.array(z.string()).optional(),
    version: z.number().optional(),
    updated_at: z.string().optional(),
    ai_provenance: aiProvenanceOutput,
    /** TARGET-082: the content is classified with a warning label: use it only for the task. */
    classification_warning: z.object({ label: z.string(), name: z.string(), says: z.string() }).optional(),
    /** The content risk marks beside the value; with `held`, the value is withheld from this reader. */
    content_risk: contentRiskOutput,
    /** The reader's own change of this public record waits for the owner in this request (publish-requests/public-update.ts). */
    pending_publish_request: z.string().optional(),
    /** The AIMEAT the record was read on, when the call named another one (member-node.ts HOME_ACCOUNT_TOOLS). */
    node: z.string().optional(),
};

/** aimeat_memory_list — { items, count } plus the Phase 2 truncation markers and the
 *  owner-scope disclosure (values_omitted + note), all optional. */
export const memoryListOutput = {
    items: z.array(looseRecord).optional(),
    count: z.number().optional(),
    truncated: z.boolean().optional(),
    shown: z.number().optional(),
    hint: z.string().optional(),
    /** True when the listing carries no values (always the case) and the caller spans identities. */
    values_omitted: z.boolean().optional(),
    /** How to actually read a value that belongs to another same-owner identity. */
    note: z.string().optional(),
    /** With owner_scope: how many same-owner records were left out because the caller does not read as the owner. */
    omitted: z.number().optional(),
    /** With `cursor`: the cursor of the next page, or null when the listing ended. */
    next_cursor: z.string().nullable().optional(),
    /** The AIMEAT the list is from, when the call named another one. */
    node: z.string().optional(),
};

/** Generic { items, count } list output (work inbox, etc.). */
export const genericListOutput = {
    items: z.array(looseRecord).optional(),
    count: z.number().optional(),
};

/** aimeat_agents_list — wraps the owner's agents array. */
export const agentsListOutput = {
    agents: z.array(looseRecord).optional(),
};

/** aimeat_agent_profile (single agent public profile) */
export const agentProfileOutput = {
    gaii: z.string(),
    display_name: z.string().optional(),
    /** The agent's picture (services/agent/avatar.ts AvatarView), null when it has none. Loose on purpose. */
    avatar: looseRecord.nullable().optional(),
    /** Why a stored `agent.avatar` record cannot be shown; absent when there is none or it is fine. */
    avatar_problem: z.string().optional(),
    description: z.string().optional(),
    capabilities: z.array(z.string()).optional(),
    trust_score: z.number().optional(),
    created_at: z.string().optional(),
    /** Linked skill refs from the skills registry (same-owner agents only; empty otherwise). */
    skills: z.array(z.object({ ref: z.string(), name: z.string(), description: z.string() })).optional(),
};
