/**
 * @file operator-config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Operator config-enactment MCP tools (Claude-as-operator, Phase 3).
 *   Every WRITE follows PROPOSE-THEN-CONFIRM: called without confirm_token the tool
 *   applies nothing — it returns { current, proposed, diff, confirm_token } for the
 *   human to review; called again with the token (bound to the exact proposed payload,
 *   single-use, 10 min TTL) it applies. Server MCP surface only (not the connector CLI).
 *
 *   Tool: aimeat_operator_agent_configure — update a SAME-OWNER agent's display_name /
 *   description / mode / tags / scopes / clearance. Scope changes NARROW the granted set; they add
 *   only for a caller holding agent:permissions-add, and then only words the caller holds itself
 *   (that word included) and never to itself (services/agent/scope-add.ts), so an agent can never
 *   talk itself into more privilege through this tool.
 * @structure registerOperatorConfigTools() — registers the tools on an McpServer
 * @usage
 *   import { registerOperatorConfigTools } from './operator-config.js';
 * @version-history
 *   2026-12-25 — aimeat_operator_agent_configure passes purchase_limit (security review, item E2.4).
 *   2026-12-24 — A caller holding agent:permissions-add hands that word on and raises another agent's
 *     clearance up to its own (services/agent/scope-add.ts, clearance.ts; security review, item 50.5e).
 *   2026-12-23 — aimeat_operator_ai_config passes app_allowlist (security review portion 31, decision D3).
 *   2026-12-15 — aimeat_operator_agent_configure calls services/agent/operator-configure.ts, its handler
 *     body moved out unchanged, which POST /v1/agents/:name/configure runs for the CLI and connector tool.
 *   2026-12-14 — aimeat_operator_ai_config calls services/operator-ai/operator-ai-config.ts, moved out unchanged,
 *     which POST /v1/ai/config runs for the CLI and connector tool.
 *   2026-12-13 — aimeat_operator_ai_config passes the node's baseUrl to resolveMcpWriteTarget, whose
 *     memory:write-as-owner refusal now hands the one-press allow address.
 *   2026-11-26 — aimeat_operator_agent_configure: an agent an operator service made never adds scopes to
 *     another agent (services/operator-services-record/agent-check.ts); aimeat_operator_ai_config refuses it
 *     the owner's AI settings (services/operator-services/write-fence.ts).
 *   2026-10-29 — aimeat_operator_agent_configure adds scopes for a caller holding agent:permissions-add,
 *     on the rule PATCH /v1/agents/:name/scopes asks (services/agent-scope-add.ts), and tells the
 *     owner of each addition (wish-omistajan-ai-voi-lis-t-agenttien-oikeuksia-kun-omistaja-niin).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-18 — aimeat_operator_ai_config writes `openrouter.settings` on the version it read
 *     (expectedVersion) and merges into a write made in between, read again, so an agent's cap or a
 *     POST /v1/ai/settings at the same moment persists (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   2026-10-18 — aimeat_operator_agent_configure takes `clearance`, the highest classification the
 *     agent may read, written through services/agent-clearance.ts: lowering only, never the caller's
 *     own, checked at propose time as a dry run (plan doc-mvdipuyqraas, L2.3).
 *   2026-10-06 — aimeat_operator_agent_configure and aimeat_operator_ai_config register the catalog's
 *     schema (secaudit 2026-10 follow-up, Part B).
 *   2026-10-05 -- The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9).
 *   v1.4.0 -- 2026-09-28 -- aimeat_operator_ai_config shows the node's recommended models (read-only) and points to aimeat_ai_policy_set.
 *   v1.3.1 -- 2026-09-26 -- The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.3.0 -- 2026-08-11 -- aimeat_operator_agent_configure writes through
 *     services/agent-profile-write.ts, which the two REST doors for these fields already call.
 *     Three things the shared writer does and this tool did not. Tags were stored verbatim, so
 *     "Ops Team!" landed here and was refused by PATCH /v1/agents/:name/tags and by
 *     aimeat_agent_tags_set, with no cap on how many; they are now trimmed, lowercased,
 *     de-duplicated and capped at 20, and a malformed one refuses the call. A mode change did not
 *     re-derive the Hello Integration step list, so an agent moved to task-runner kept the long
 *     flow and read 7/16 where the truth was 7/7. And an empty scope list was accepted, which left
 *     an agent holding nothing and its whole tool surface filtered away; PATCH
 *     /v1/agents/:name/scopes has always refused that. The field rules now run at PROPOSE time too,
 *     so the diff the owner reads is the value that will be stored, and the SSE wake is the global
 *     'agents' broadcast both REST doors emit rather than an owner-scoped one an operator view
 *     never saw.
 *   v1.2.0 -- 2026-08-11 -- aimeat_operator_ai_config writes through services/memory-write.ts and
 *     resolves its target through routes/memory/owner-target.ts, which is where the reserved-key
 *     guard lives. It wrote `openrouter.settings` straight to storage before, so the one key class
 *     the server itself reads and trusts was reachable here without the memory:write-reserved grant
 *     that /v1/memory demands for it, and without the record's ceilings, archive guard, provenance
 *     stamp or any of the fan-out a memory write sets off. aimeat_operator_agent_configure still
 *     calls storage.updateAgent directly: that is an agent-record write, and its shared home is
 *     services/agent-profile-write.ts.
 *   v1.0.0 -- 2026-07-05 -- Initial: agent-configure with propose-then-confirm.
 *   v1.1.0 -- 2026-08-08 -- The narrow-only guard no longer exempts a target that holds '*'. It did,
 *     because an agent with everything could not gain anything -- true until memory:write-reserved
 *     became the one scope '*' deliberately does not carry, at which point a '*' agent could propose
 *     it for itself and confirm it in the next call (the confirm token binds to the caller, so the
 *     "show the owner" step is instruction text). Coverage now comes from utils/scope-coverage.ts.
 */
import { McpServer } from '@modelcontextprotocol/server';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { localAccountName } from '../utils/gaii.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { operatorAiConfig } from '../services/operator-ai/operator-ai-config.js';
import { operatorAgentConfigure } from '../services/agent/operator-configure.js';
import type { CallerContext } from '../services/caller-context.js';

export function registerOperatorConfigTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    _emitResourceUpdated: (agentGaii: string, uri: string) => void,
    _emitResourceListChanged: (agentGaii: string) => void,
    /** The session's own scopes, for the write-as-owner requirement on the AI settings tool. */
    sessionScopes: string[] = [],
    /** The session's caller (services/caller-context.ts), for the shared memory write. */
    caller: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();
    const callerOwner = localAccountName(agentGaii) || null;

    const err = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });
    const ok = (payload: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(payload) }] });

    mcp.registerTool(
        'aimeat_operator_agent_configure',
        {
            description: descriptionFor('aimeat_operator_agent_configure'),
            // The catalog's schema, which carries the bounds this tool wrote (secaudit 2026-10 follow-up, Part B).
            inputSchema: zodShapeFor('aimeat_operator_agent_configure'),
            annotations: annotationsFor('aimeat_operator_agent_configure'),
        },
        async ({ agent_name, display_name, description, mode, tags, scopes, clearance, confirm_token, purchase_limit }) => {
            // services/agent/operator-configure.ts, which POST /v1/agents/:name/configure runs for the CLI and connector tool.
            const r = await operatorAgentConfigure({ storage, config }, { agentGaii, callerOwner, caller },
                { agent_name, display_name, description, mode, tags, scopes, clearance, confirm_token, purchase_limit });
            if (r.ok) return ok(r.data);
            return err(r.code ? `${r.code}: ${r.message}` : r.message);
        },
    );

    // ── aimeat_operator_ai_config — the owner's AI routing + budget (NEVER the API key) ──
    // Safe subset of the `openrouter.settings` record: daily budget and model routing.
    // The encrypted key lives in a SEPARATE record (openrouter.apikey) this tool cannot touch.
    mcp.registerTool(
        'aimeat_operator_ai_config',
        {
            description: descriptionFor('aimeat_operator_ai_config'),
            // The catalog's schema, which carries the bounds this tool wrote (secaudit 2026-10 follow-up, Part B).
            inputSchema: zodShapeFor('aimeat_operator_ai_config'),
            annotations: annotationsFor('aimeat_operator_ai_config'),
        },
        async ({ daily_budget_usd, model, reasoning_model, execution_model, app_allowlist, confirm_token }) => {
            if (!callerOwner) return err('Could not resolve the calling agent\'s owner');
            // services/operator-ai/operator-ai-config.ts, which POST /v1/ai/config runs for the CLI and connector tool.
            const r = await operatorAiConfig({ storage, config }, {
                agentGaii, ownerName: callerOwner, scopes: sessionScopes, principalView: caller().principalView,
            }, { daily_budget_usd, model, reasoning_model, execution_model, app_allowlist, confirm_token, pipeline: 'mcp.operator_ai_config' });
            return r.ok ? ok(r.data) : err(`${r.code}: ${r.message}`);
        },
    );
}
