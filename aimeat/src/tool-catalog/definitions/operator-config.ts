/**
 * @file operator-config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog metadata for the operator propose-then-confirm tools (mcp/operator-config.ts):
 *   aimeat_operator_agent_configure and aimeat_operator_ai_config. Moved unchanged out of
 *   ./capabilities-groups-skills.ts (max-file-lines); re-assembled right after it in definitions.ts,
 *   so the catalog order is the same.
 * @structure operatorConfigTools — the two definitions
 * @usage imported by catalog/definitions.ts into CLI_FALLBACK_TOOL_DEFINITIONS
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-25 — aimeat_operator_agent_configure takes purchase_limit (security review, item E2.4).
 *   2026-12-24 — aimeat_operator_agent_configure: agent:permissions-add may be handed on, and raises a
 *     clearance up to the caller's own (security review, item 50.5e).
 *   2026-12-23 — aimeat_operator_ai_config takes app_allowlist, and its description says that a budget
 *     alone goes through POST /v1/ai/config too, as it has since 2026-12-15 (decision D3, portion 31).
 *   2026-12-22 — Both descriptions say what `refused` means (security review portion 31).
 *   2026-12-15 — aimeat_operator_agent_configure's description: the connector and the CLI propose then
 *     confirm through POST /v1/agents/:name/configure, as the node MCP tool does.
 *   2026-12-14 — aimeat_operator_ai_config's description names POST /v1/ai/config for the CLI's model choices.
 *   2026-10-29 — aimeat_operator_agent_configure says when it adds scopes: agent:permissions-add, from the
 *     caller's own (wish-omistajan-ai-voi-lis-t-agenttien-oikeuksia-kun-omistaja-niin).
 *   2026-10-29 — Moved unchanged out of ./capabilities-groups-skills.ts (max-file-lines).
 */
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { z } from 'zod';
import type { AimeatToolDefinition } from './types.js';

export const operatorConfigTools = [
    {
        name: 'aimeat_operator_agent_configure',
        description: 'Configure a same-owner agent with PROPOSE-THEN-CONFIRM. Without confirm_token nothing is applied: the tool returns the current state, the proposed state, a field-level diff, and a single-use confirm_token (10 min TTL) bound to exactly this change — show the diff to the owner. Calling again with the same arguments plus the token applies it; changing anything invalidates the token. If one of these fields changed after the proposal, nothing is applied: the answer has refused (CHANGED_SINCE_PROPOSAL) and a new proposal. Configurable: display_name, description, mode, tags, scopes, clearance. Scope changes narrow the granted set; they add a permission only when you hold agent:permissions-add, and then only permissions you hold yourself (agent:permissions-add itself included), never to yourself. The owner is told of every addition on their account feed and in their notifications. clearance (the highest classification the agent may read) is lowered with agent:permissions, and raised with agent:permissions-add as well, never above your own clearance; no agent changes its own. purchase_limit is the exception to proposing: sent alone, it sets at once how much money the other agent may spend on purchases in a day, and with an empty object it answers the limits and what was spent today. Setting it needs commerce:buy and agent:permissions-add, and goes at most to your own limit in that currency; you never set your own. With no limit in a currency the agent spends nothing in it. The connector and the CLI work the same way, through POST /v1/agents/:name/configure.',
        caller: 'agent', othersText: 'none',
        visibility: { publicMcp: true, connectorMcp: true, cliFallback: true },
        annotations: { title: 'Configure Agent (Propose-then-Confirm)', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Rewriting an agent's PERMISSIONS is its own word, and no wildcard carries it. PATCH
        // /v1/agents/:name/scopes asks an agent the same two words and lets it narrow, and add only
        // with agent:permissions-add on top (QA audit D2-02; services/agent/scope-add.ts, asked in the
        // handler), and the propose-then-confirm dance here binds the
        // token to the CALLER — so the same agent mints and redeems it in two consecutive calls, and
        // the "show this diff to the owner" text is instruction rather than a gate.
        // The words PATCH /v1/agents/:name/mode asks (secaudit 2026-10 follow-up, A4).
        scope: ['agent:permissions', 'agent:write'],
        surfaces: ['agent', 'admin'],
        input: {
            agent_name: { type: 'string', required: true, description: 'Which same-owner agent to configure.' },
            display_name: { type: 'string', description: 'New display name.' },
            description: { type: 'string', description: 'New description.' },
            mode: { type: 'string', enum: ['interactive', 'autonomous', 'task-runner', 'coordinator', 'workstation'], description: 'New agent mode.' },
            tags: { type: 'array', description: 'Replacement tag list.', zod: z.array(z.string().max(INPUT_LIMITS.name)) },
            scopes: { type: 'array', description: 'Replacement scope list. Narrowing always; adding only with agent:permissions-add, from the permissions you hold yourself.', zod: z.array(z.string().max(INPUT_LIMITS.id)) },
            clearance: { type: 'string', description: 'The highest classification the agent may read, as the classification\'s id (for example sisainen); content classified higher is hidden from it while classification is on. You can set a lower one, or one where there was none. Raising it needs agent:permissions-add and goes at most to your own clearance; null (no limit) needs that you have no limit yourself. You cannot change your own.', zod: z.string().max(40).nullable() },
            purchase_limit: { type: 'object', description: 'Alone, without the other fields: { currency: "EUR" or "USD", per_day: an amount in that currency, or null to remove the limit }. Applied at once. An empty object reads the limits.', zod: z.object({
                currency: z.string().max(8).optional(),
                per_day: z.number().min(0).max(1_000_000).nullable().optional(),
            }) },
            confirm_token: { type: 'string', description: 'On the node\'s own MCP: the token from the propose step; omit it to propose and see the change first. The shell and the connector apply directly, because the REST routes take no token.' },
        },
    },
    {
        name: 'aimeat_operator_ai_config',
        description: 'Inspect or change the owner\'s AI routing, daily budget and the list of apps that may use their AI, with PROPOSE-THEN-CONFIRM. With no fields: returns the current safe view (daily_budget_usd, model, reasoning_model, execution_model, app_allowlist). With fields but no confirm_token: applies NOTHING — returns current/proposed/diff + a single-use token (10 min) bound to exactly this change; show the diff to the owner. With the token: applies. If the owner changed one of these fields after the proposal, nothing is applied: the answer has refused (CHANGED_SINCE_PROPOSAL) and a new proposal. The API key is stored separately and can NEVER be read or changed through this tool. When an app\'s AI call is refused with APP_NOT_ALLOWED, the owner keeps a list and the app is not on it: read app_allowlist here, and propose the whole list with the app added. (Connector/CLI: the same propose-then-confirm, through POST /v1/ai/config. It asks an agent memory:write-reserved and memory:write-as-owner.)',
        caller: 'agent', othersText: 'none',
        visibility: { publicMcp: true, connectorMcp: true, cliFallback: true },
        annotations: { title: 'Configure AI Routing & Budget (Propose-then-Confirm)', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Writes keys the server itself trusts (openrouter.*, ai-usage.*, profile.*).
        scope: 'memory:write-reserved',
        surfaces: ['agent', 'admin'],
        input: {
            daily_budget_usd: { type: 'number', description: 'Daily AI spend cap in USD (0-1000).', zod: z.number().min(0).max(1000) },
            model: { type: 'string', description: 'Default model id.' },
            reasoning_model: { type: 'string', description: 'Model for modelRole "reasoning".' },
            execution_model: { type: 'string', description: 'Model for modelRole "execution".' },
            app_allowlist: {
                type: 'array',
                description: 'The apps that may use the owner\'s AI, as the whole new list. An app is its file name without .html ("notes"); another person\'s app is "<owner>/<app>" ("bob/notes"). null: no list, every app may use it (the default). An empty list: no app may. Read the current list first: a name you leave out is refused from then on.',
                // The bounds of services/ai/app-limits.ts (APP_LIMIT_BOUNDS), which checks the list again;
                // the catalog imports no service.
                zod: z.array(z.string().min(1).max(300)).max(1000).nullable(),
            },
            confirm_token: { type: 'string', description: 'The token from the propose step; omit it to propose and see the change first.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
