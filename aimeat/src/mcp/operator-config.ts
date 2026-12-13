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
 *   only for a caller holding agent:permissions-add, which the owner gives in person, and then only
 *   words the caller holds itself and never to itself (services/agent/scope-add.ts), so an agent
 *   can never talk itself into more privilege through this tool.
 * @structure registerOperatorConfigTools() — registers the tools on an McpServer
 * @usage
 *   import { registerOperatorConfigTools } from './operator-config.js';
 * @version-history
 *   2026-12-13 — aimeat_operator_ai_config passes the node's baseUrl to resolveMcpWriteTarget, whose
 *     memory:write-as-owner refusal now hands the one-press allow address.
 *   2026-11-26 — aimeat_operator_agent_configure: an agent an operator service made never adds scopes to
 *     another agent (services/operator-services/agent-check.ts); aimeat_operator_ai_config refuses it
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
import type { Storage, AgentRecord } from '../storage/interface.js';
import { localAccountName } from '../utils/gaii.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { mintConfirmToken, verifyConfirmToken, ConfirmTokenError } from '../services/operator/confirm.js';
import { logger } from '../utils/logger.js';
import { checkScopeAddition, recordScopeAddition } from '../services/agent/scope-add.js';
import { resolveMcpWriteTarget } from '../services/write-target.js';
import { writeMemoryRecord } from '../services/memory/write.js';
import { CAS_ATTEMPTS } from '../services/record-cas.js';
import { recommendedModelsOf } from '../services/ai/policy-store.js';
import {
    normaliseAgentProfile, loadSameOwnerAgent, setAgentProfile,
    type AgentProfileFields,
} from '../services/agent/profile-write.js';
import type { CallerContext } from '../services/caller-context.js';
import { isOperatorServiceAgent } from '../services/operator-services/agent-check.js';
import { operatorServiceWriteRefusal } from '../services/operator-services/write-fence.js';
import { setAgentClearance } from '../services/agent/clearance.js';

const CONFIGURE_ACTION = 'agent_configure';

interface AgentConfigChange {
    display_name?: string;
    description?: string;
    mode?: string;
    tags?: string[];
    scopes?: string[];
    /** The highest classification label the agent may read; null = no limit (plan doc-mvdipuyqraas L2). */
    clearance?: string | null;
}

function currentView(agent: AgentRecord): AgentConfigChange {
    return {
        display_name: agent.displayName,
        description: agent.description,
        mode: (agent as { mode?: string }).mode ?? 'interactive',
        tags: agent.tags ?? [],
        scopes: (agent as { defaultScopes?: string[] }).defaultScopes ?? [],
        clearance: agent.clearance ?? null,
    };
}

/** The tool's snake_case payload in the field names services/agent/profile-write.ts writes. */
function profileFieldsOf(change: AgentConfigChange): AgentProfileFields {
    return {
        ...(change.display_name !== undefined ? { displayName: change.display_name } : {}),
        ...(change.description !== undefined ? { description: change.description } : {}),
        ...(change.mode !== undefined ? { mode: change.mode } : {}),
        ...(change.tags !== undefined ? { tags: change.tags } : {}),
        ...(change.scopes !== undefined ? { defaultScopes: change.scopes } : {}),
    };
}

function diffOf(current: AgentConfigChange, proposed: AgentConfigChange): Record<string, { from: unknown; to: unknown }> {
    const diff: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of Object.keys(proposed) as Array<keyof AgentConfigChange>) {
        if (proposed[key] === undefined) continue;
        if (JSON.stringify(current[key]) !== JSON.stringify(proposed[key])) {
            diff[key] = { from: current[key], to: proposed[key] };
        }
    }
    return diff;
}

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
        async ({ agent_name, display_name, description, mode, tags, scopes, clearance, confirm_token }) => {
            if (!callerOwner) return err('Could not resolve the calling agent\'s owner');
            // One target resolution, the writer's: a bare name becomes a GAII under the CALLER's
            // own owner, and anything already GAII-shaped has to survive the ownership check below
            // before it is read or written. Both doors resolve a name the same way now.
            const target = await loadSameOwnerAgent({ storage, config }, callerOwner, agent_name, '');
            if (!target.ok) return err(`No agent "${agent_name}" under owner ${callerOwner}`);
            const { gaii: targetGaii, agent } = target;

            const proposed: AgentConfigChange = {};
            if (display_name !== undefined) proposed.display_name = display_name;
            if (description !== undefined) proposed.description = description;
            if (mode !== undefined) proposed.mode = mode;
            if (tags !== undefined) proposed.tags = tags;
            if (scopes !== undefined) proposed.scopes = scopes;
            if (clearance !== undefined) proposed.clearance = clearance === '' ? null : clearance;
            if (Object.keys(proposed).length === 0) {
                return ok({ agent: agent_name, current: currentView(agent), diff: {}, note: 'Nothing proposed — pass the fields to change.' });
            }

            // Privilege guard: scope changes may only narrow. Applies at propose time too,
            // so a widening proposal is rejected before it can even be shown as approvable.
            //
            // This used to skip itself entirely when the target held '*' — `added.length > 0 &&
            // !granted.has('*')` — on the reasoning that an agent with everything cannot gain
            // anything. That held until exactly one scope stopped being covered by '*'. An agent
            // could then propose ['*','memory:write-reserved'] for ITSELF and confirm it in the
            // next call, because the confirm token binds to the caller: the "show this diff to the
            // owner" step below is instruction text, not a gate. The end of that path is writing
            // openrouter.settings into the owner's namespace.
            //
            // So: no escape hatch, and coverage is decided by utils/scope-coverage.ts rather than
            // by testing for '*' here. Anything the target does not already effectively hold is an
            // addition, whatever its current scopes look like.
            //
            // An addition passes only on the rule PATCH /v1/agents/:name/scopes asks
            // (services/agent/scope-add.ts): the caller holds agent:permissions-add, which only the
            // owner in person gives, and adds words it holds itself, never that word, never to
            // itself. Asked at propose time and again at confirm, on the session's scopes narrowed to
            // the caller's record, so a word the owner took away in between stops the change. The '*'
            // self-escalation above stays refused: an agent never adds to its own list.
            let scopesAdded: string[] = [];
            if (proposed.scopes) {
                const c = caller();
                const check = checkScopeAddition({ gaii: c.principal, scopes: c.scopes, inPerson: c.inPerson,
                    operatorService: !c.inPerson && await isOperatorServiceAgent(storage, config, c.principal) }, agent, proposed.scopes);
                if (!check.ok) {
                    const asked = (check.details.added as string[] | undefined) ?? [];
                    return err(`${check.code}: ${check.message}${asked.length ? ` Asked to add: ${asked.join(', ')}.` : ''}`);
                }
                scopesAdded = check.added;
            }

            // The field vocabulary is services/agent/profile-write.ts, and it runs HERE as well as
            // on the write, so a malformed tag or an empty scope list is refused before a token is
            // minted and the diff the owner reads is the value that will be stored. Tags come back
            // trimmed, lowercased and de-duplicated; the token binds to that form, and it has to,
            // because that is what the confirm call will write.
            const normalised = normaliseAgentProfile(config, profileFieldsOf(proposed));
            if (!normalised.ok) return err(`${normalised.code}: ${normalised.message}`);

            // The clearance has its own writer and its own rules (services/agent/clearance.ts): an
            // agent lowers another agent's only, never its own, and a raise or a removal is the
            // owner's in person, which an MCP session never is. Asked at propose time too, as a dry
            // run, so a refused change is never shown as approvable.
            if (proposed.clearance !== undefined) {
                const check = await setAgentClearance({ storage, config }, caller(), agent_name, proposed.clearance, { dryRun: true });
                if (!check.ok) return err(`${check.code}: ${check.message}`);
            }
            if (normalised.updates.tags !== undefined) proposed.tags = normalised.updates.tags;

            const current = currentView(agent);
            const diff = diffOf(current, proposed);
            if (Object.keys(diff).length === 0) {
                return ok({ agent: agent_name, current, diff, note: 'Proposed values equal current state — nothing to apply.' });
            }

            // PROPOSE: no token -> return the plan + a token bound to this exact payload.
            if (!confirm_token) {
                const token = await mintConfirmToken(agentGaii, CONFIGURE_ACTION, { targetGaii, proposed });
                return ok({
                    mode: 'proposal',
                    agent: agent_name,
                    current,
                    proposed,
                    diff,
                    confirm_token: token,
                    expires_in_seconds: 600,
                    instructions: 'Show this diff to the owner. To apply EXACTLY this change, call the tool again with the same arguments plus confirm_token. Any change to the arguments invalidates the token.',
                });
            }

            // CONFIRM: verify the token binds to this exact payload, then apply.
            try {
                await verifyConfirmToken(confirm_token, agentGaii, CONFIGURE_ACTION, { targetGaii, proposed });
            } catch (e) {
                if (e instanceof ConfirmTokenError) return err(`${e.code}: ${e.message}`);
                throw e;
            }

            // ONE implementation. services/agent/profile-write.ts owns the same-owner check, the
            // field rules and the Hello Integration step-list re-derive a mode change owes, the same
            // way PATCH /v1/agents/:name/tags and /mode do. This door used to write the record
            // itself, so a tag nobody else would accept got stored and a mode change left the
            // onboarding flow counting against the wrong denominator.
            const profile = profileFieldsOf(proposed);
            let after = agent;
            if (Object.keys(profile).length > 0) {
                const outcome = await setAgentProfile({ storage, config }, callerOwner, agent_name, profile);
                if (!outcome.ok) return err(`${outcome.code}: ${outcome.message}`);
                after = outcome.agent;
            }
            if (proposed.clearance !== undefined && 'clearance' in diff) {
                const set = await setAgentClearance({ storage, config }, caller(), agent_name, proposed.clearance);
                if (!set.ok) return err(`${set.code}: ${set.message}`);
                after = set.agent;
            }
            // The owner reads every addition an agent made on the account feed and in the bell.
            if ('scopes' in diff) await recordScopeAddition({ storage, config }, agentGaii, after, scopesAdded);
            logger.info(`Operator-configure applied to ${targetGaii}`, { by: agentGaii, fields: Object.keys(diff) });
            return ok({ mode: 'applied', agent: agent_name, applied: diff, current: currentView(after) });
        },
    );

    // ── aimeat_operator_ai_config — the owner's AI routing + budget (NEVER the API key) ──
    // Safe subset of the `openrouter.settings` record: daily budget and model routing.
    // The encrypted key lives in a SEPARATE record (openrouter.apikey) this tool cannot touch.
    const AI_CONFIG_ACTION = 'ai_config';
    const AI_SETTINGS_KEY = 'openrouter.settings';

    interface AiConfigChange {
        daily_budget_usd?: number;
        model?: string;
        reasoning_model?: string;
        execution_model?: string;
    }

    mcp.registerTool(
        'aimeat_operator_ai_config',
        {
            description: descriptionFor('aimeat_operator_ai_config'),
            // The catalog's schema, which carries the bounds this tool wrote (secaudit 2026-10 follow-up, Part B).
            inputSchema: zodShapeFor('aimeat_operator_ai_config'),
            annotations: annotationsFor('aimeat_operator_ai_config'),
        },
        async ({ daily_budget_usd, model, reasoning_model, execution_model, confirm_token }) => {
            if (!callerOwner) return err('Could not resolve the calling agent\'s owner');
            // This tool writes into the OWNER's namespace, and the platform decides that move in one
            // place: services/write-target.ts. It answers two questions this door used to
            // answer for itself, or not at all. memory:write-as-owner was checked here by hand. The
            // reserved-key guard was not checked anywhere: `openrouter.settings` is one of the keys
            // the server itself reads and trusts (the URL a decrypted AI key is sent to lives in
            // it), so writing it on the owner's behalf costs the separate memory:write-reserved
            // grant that sits outside every wildcard — the same refusal /v1/memory has always given.
            const target = resolveMcpWriteTarget({
                agentGaii, ownerName: callerOwner, nodeId: config.nodeId, baseUrl: config.baseUrl,
                scopes: sessionScopes, key: AI_SETTINGS_KEY, ownerScope: true,
            });
            if ('deny' in target) return err(`${target.deny.error}: ${target.deny.message} ${target.deny.how_to_fix}`);
            // openrouter.settings is no operator service's prefix: its agent never writes it (operator-services/write-fence.ts).
            const fenced = await operatorServiceWriteRefusal(storage, config, agentGaii, AI_SETTINGS_KEY);
            if (fenced) return err(`${fenced.code}: ${fenced.message}`);
            const ownerGhii = target.gaii;
            // One read, made again when the versioned write below finds a write made in between.
            const readSettings = () => storage.getMemory(ownerGhii, AI_SETTINGS_KEY);
            const record = await readSettings();
            const settings = (record?.value ?? {}) as Record<string, unknown>;

            const proposed: AiConfigChange = {};
            if (daily_budget_usd !== undefined) proposed.daily_budget_usd = daily_budget_usd;
            if (model !== undefined) proposed.model = model;
            if (reasoning_model !== undefined) proposed.reasoning_model = reasoning_model;
            if (execution_model !== undefined) proposed.execution_model = execution_model;
            if (Object.keys(proposed).length === 0) {
                return ok({
                    current: {
                        daily_budget_usd: settings.daily_budget_usd ?? 1.0,
                        model: settings.model ?? null,
                        reasoning_model: settings.reasoningModel ?? null,
                        execution_model: settings.executionModel ?? null,
                    },
                    // The node's recommended models, read-only here: which models the owner's calls may
                    // use at all is the model policy (aimeat_ai_policy_set), not this record.
                    recommended_models: recommendedModelsOf(config),
                    note: 'Nothing proposed — pass the fields to change. Which models are allowed at all is the model policy: aimeat_ai_policy_set.',
                });
            }

            const current: AiConfigChange = {
                daily_budget_usd: typeof settings.daily_budget_usd === 'number' ? settings.daily_budget_usd : 1.0,
                model: settings.model as string | undefined,
                reasoning_model: settings.reasoningModel as string | undefined,
                execution_model: settings.executionModel as string | undefined,
            };
            const diff: Record<string, { from: unknown; to: unknown }> = {};
            for (const key of Object.keys(proposed) as Array<keyof AiConfigChange>) {
                if (JSON.stringify(current[key] ?? null) !== JSON.stringify(proposed[key] ?? null)) {
                    diff[key] = { from: current[key] ?? null, to: proposed[key] };
                }
            }
            if (Object.keys(diff).length === 0) {
                return ok({ current, diff, note: 'Proposed values equal current state — nothing to apply.' });
            }

            if (!confirm_token) {
                const token = await mintConfirmToken(agentGaii, AI_CONFIG_ACTION, proposed);
                return ok({
                    mode: 'proposal',
                    current,
                    proposed,
                    diff,
                    confirm_token: token,
                    expires_in_seconds: 600,
                    instructions: 'Show this diff to the owner. To apply EXACTLY this change, call again with the same arguments plus confirm_token.',
                });
            }

            try {
                await verifyConfirmToken(confirm_token, agentGaii, AI_CONFIG_ACTION, proposed);
            } catch (e) {
                if (e instanceof ConfirmTokenError) return err(`${e.code}: ${e.message}`);
                throw e;
            }

            // ONE implementation. services/memory/write.ts owns the record shape, the ceilings, the
            // archive guard, the provenance stamp and everything a write sets off, the same way
            // POST /v1/memory does — this door used to reach storage itself, so a change to the
            // owner's AI settings landed with none of it and nothing else on the node heard about it.
            // The write is on the version read (expectedVersion), and a write made in between (an
            // agent's cap, POST /v1/ai/settings) is read again and merged into, so it stays.
            let stored = record;
            let written: Awaited<ReturnType<typeof writeMemoryRecord>> | null = null;
            for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
                if (attempt > 0) stored = await readSettings();
                const merged: Record<string, unknown> = { ...((stored?.value ?? {}) as Record<string, unknown>) };
                if (proposed.daily_budget_usd !== undefined) merged.daily_budget_usd = proposed.daily_budget_usd;
                if (proposed.model !== undefined) merged.model = proposed.model;
                if (proposed.reasoning_model !== undefined) merged.reasoningModel = proposed.reasoning_model;
                if (proposed.execution_model !== undefined) merged.executionModel = proposed.execution_model;
                written = await writeMemoryRecord({ storage, config }, {
                    ...caller().principalView, targetGaii: ownerGhii,
                }, {
                    key: AI_SETTINGS_KEY,
                    value: merged,
                    visibility: stored?.visibility ?? 'private',
                    tags: stored?.tags ?? ['openrouter'],
                    pipeline: 'mcp.operator_ai_config',
                    ownerScoped: true,
                    expectedVersion: stored?.version ?? 0,
                    // The word the owner ticked for this door (tool-catalog/scopes.ts), rather than a
                    // memory:write that nobody granting an operator agent was asked about.
                    authorisingScope: 'memory:write-reserved',
                });
                if (written.ok || written.code !== 'VERSION_CONFLICT') break;
            }
            if (!written?.ok) return err(written ? `${written.code}: ${written.message}` : 'The AI settings could not be written.');
            logger.info(`Operator ai-config applied for ${callerOwner}`, { by: agentGaii, fields: Object.keys(diff) });
            return ok({ mode: 'applied', applied: diff });
        },
    );
}
