/**
 * @file src/services/operator-ai/operator-ai-config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent proposes a change to its owner's AI settings (the daily budget, the three model
 *   choices and the list of apps that may use the AI, in openrouter.settings) and applies it with the confirm token the proposal gave, so
 *   the owner sees exactly what changes before it does. With nothing to change it answers the current
 *   settings and the node's recommended models. One function for the node MCP tool
 *   aimeat_operator_ai_config and POST /v1/ai/config, which the CLI and connector tool call.
 * @structure operatorAiConfig(deps, caller, input) → OperatorAiConfigResult · AI_SETTINGS_KEY
 * @usage const r = await operatorAiConfig({ storage, config }, caller, { model, confirm_token });
 * @version-history
 *   2026-12-23 — app_allowlist: the apps that may use the AI, which only POST /v1/ai/settings wrote
 *     (decision D3, security review portion 31).
 *   2026-12-22 — An applied change writes the account event the other AI settings write (settings-trail.ts;
 *     security review portion 31, coherence C8). An agent's confirmed change does not replace a field the
 *     owner changed after the proposal: the answer is a new proposal with `refused` (F-f37e6fda39).
 *   2026-12-14 — The owner in person (inPerson) writes their own record, as on POST /v1/ai/settings; the
 *     agent's checks refused them with SCOPE_DENIED on POST /v1/ai/config (change-prover run).
 *   2026-12-14 — Initial. Moved out of mcp/operator-config.ts unchanged, so the CLI tool reaches the
 *     model choices it answered as unsupported (decision of 2026-12-14: the CLI works like MCP).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { mintConfirmToken, verifyConfirmToken, stateDigest, ConfirmTokenError } from '../operator-record/confirm.js';
import { logger } from '../../utils/logger.js';
import { resolveMcpWriteTarget } from '../record/write-target.js';
import { writeMemoryRecord } from '../memory/write.js';
import { CAS_ATTEMPTS } from '../record-cas.js';
import { recommendedModelsOf } from '../ai/policy-store.js';
import { appAllowlistProblem } from '../ai/app-limits.js';
import { recordAiSettingsApplied, type AiSettingsChange } from '../ai/settings-trail.js';
import { PROPOSAL_REFUSAL } from '../ai/settings-proposal.js';
import { operatorServiceWriteRefusal } from '../operator-services/write-fence.js';

/** The owner's AI settings record, which the server itself reads and trusts. */
export const AI_SETTINGS_KEY = 'openrouter.settings';
const AI_CONFIG_ACTION = 'ai_config';

/** The calling agent: its GAII, its owner's account name, its session's scopes and principal view. */
export interface OperatorAiConfigCaller {
    agentGaii: string;
    ownerName: string;
    scopes: string[];
    principalView: { principal: string; owner: string; roles: string[]; scopes: string[] };
    /** The account holder in person (POST /v1/ai/config): the record is their own, and the agent's checks do not apply. */
    inPerson?: boolean;
}

export interface AiConfigChange {
    daily_budget_usd?: number;
    model?: string;
    reasoning_model?: string;
    execution_model?: string;
    /** The apps that may use the AI. null: no list, every app may; an empty list: no app may. */
    app_allowlist?: string[] | null;
}

export interface OperatorAiConfigInput extends AiConfigChange {
    confirm_token?: string;
    /** Which surface this came from, for the provenance record. */
    pipeline: string;
}

export type OperatorAiConfigResult =
    | { ok: true; data: Record<string, unknown> }
    | { ok: false; status: number; code: string; message: string };

/** The values of the settings record this tool reads and changes. A stored app list that is no list is
 *  shown as none, which is how the calls read it (call-guards.ts assertAppAllowed). */
const currentOf = (s: Record<string, unknown>): AiConfigChange => ({
    daily_budget_usd: typeof s.daily_budget_usd === 'number' ? s.daily_budget_usd : 1.0,
    model: s.model as string | undefined,
    reasoning_model: s.reasoningModel as string | undefined,
    execution_model: s.executionModel as string | undefined,
    app_allowlist: Array.isArray(s.app_allowlist) ? s.app_allowlist as string[] : null,
});

/** The applied fields as the account event names them. */
function changedWord(diff: Record<string, unknown>): AiSettingsChange {
    const models = ['model', 'reasoning_model', 'execution_model'].some(k => k in diff);
    const rest = !models ? 'budget' : 'daily_budget_usd' in diff ? 'budget and models' : 'models';
    if (!('app_allowlist' in diff)) return rest;
    return models || 'daily_budget_usd' in diff ? `${rest}, allowlist` : 'allowlist';
}

export async function operatorAiConfig(
    deps: { storage: Storage; config: AimeatConfig },
    caller: OperatorAiConfigCaller,
    input: OperatorAiConfigInput,
): Promise<OperatorAiConfigResult> {
    const { storage, config } = deps;
    const { agentGaii } = caller;
    // This writes into the OWNER's namespace, and the platform decides that move in one place:
    // services/record/write-target.ts. `openrouter.settings` is one of the keys the server itself reads and
    // trusts (the URL a decrypted AI key is sent to lives in it), so writing it on the owner's behalf
    // costs the separate memory:write-reserved grant that sits outside every wildcard.
    // The owner in person writes their own record, as on POST /v1/ai/settings: the agent's checks
    // below (memory:write-as-owner, the operator-service fence) are about acting in someone's name.
    let ownerGhii: string;
    if (caller.inPerson) {
        ownerGhii = `${caller.ownerName}@${config.nodeId}`;
    } else {
        const target = resolveMcpWriteTarget({
            agentGaii, ownerName: caller.ownerName, nodeId: config.nodeId, baseUrl: config.baseUrl,
            scopes: caller.scopes, key: AI_SETTINGS_KEY, ownerScope: true,
        });
        if ('deny' in target) return { ok: false, status: 403, code: target.deny.error, message: `${target.deny.message} ${target.deny.how_to_fix}` };
        // openrouter.settings is no operator service's prefix: its agent never writes it (operator-services/write-fence.ts).
        const fenced = await operatorServiceWriteRefusal(storage, config, agentGaii, AI_SETTINGS_KEY);
        if (fenced) return { ok: false, status: 403, code: fenced.code, message: fenced.message };
        ownerGhii = target.gaii;
    }
    // One read, made again when the versioned write below finds a write made in between.
    const readSettings = () => storage.getMemory(ownerGhii, AI_SETTINGS_KEY);
    const record = await readSettings();
    const settings = (record?.value ?? {}) as Record<string, unknown>;

    const proposed: AiConfigChange = {};
    if (input.daily_budget_usd !== undefined) proposed.daily_budget_usd = input.daily_budget_usd;
    if (input.model !== undefined) proposed.model = input.model;
    if (input.reasoning_model !== undefined) proposed.reasoning_model = input.reasoning_model;
    if (input.execution_model !== undefined) proposed.execution_model = input.execution_model;
    if (input.app_allowlist !== undefined) {
        // The check of POST /v1/ai/settings, the other writer of the list.
        const problem = appAllowlistProblem(input.app_allowlist);
        if (problem) return { ok: false, status: 400, code: 'INVALID_BODY', message: problem };
        proposed.app_allowlist = input.app_allowlist;
    }
    if (Object.keys(proposed).length === 0) {
        return {
            ok: true, data: {
                current: {
                    daily_budget_usd: settings.daily_budget_usd ?? 1.0,
                    model: settings.model ?? null,
                    reasoning_model: settings.reasoningModel ?? null,
                    execution_model: settings.executionModel ?? null,
                    app_allowlist: currentOf(settings).app_allowlist ?? null,
                },
                // Read-only here: which models the owner's calls may use at all is the model policy.
                recommended_models: recommendedModelsOf(config),
                note: 'Nothing proposed — pass the fields to change. Which models are allowed at all is the model policy: aimeat_ai_policy_set.',
            },
        };
    }

    const current = currentOf(settings);
    /** What the proposal is made against: the fields it changes, as they are stored. */
    const shown = (s: Record<string, unknown>) => {
        const now = currentOf(s);
        return Object.fromEntries((Object.keys(proposed) as Array<keyof AiConfigChange>).map(k => [k, now[k] ?? null]));
    };
    const diff: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of Object.keys(proposed) as Array<keyof AiConfigChange>) {
        if (JSON.stringify(current[key] ?? null) !== JSON.stringify(proposed[key] ?? null)) {
            diff[key] = { from: current[key] ?? null, to: proposed[key] };
        }
    }
    if (Object.keys(diff).length === 0) {
        return { ok: true, data: { current, diff, note: 'Proposed values equal current state — nothing to apply.' } };
    }

    if (!input.confirm_token) {
        const token = await mintConfirmToken(agentGaii, AI_CONFIG_ACTION, proposed, shown(settings));
        return {
            ok: true, data: {
                mode: 'proposal', current, proposed, diff, confirm_token: token, expires_in_seconds: 600,
                instructions: 'Show this diff to the owner. To apply EXACTLY this change, call again with the same arguments plus confirm_token.',
            },
        };
    }

    let seen: string | undefined;
    try {
        seen = await verifyConfirmToken(input.confirm_token, agentGaii, AI_CONFIG_ACTION, proposed);
    } catch (e) {
        if (e instanceof ConfirmTokenError) return { ok: false, status: 400, code: e.code, message: e.message };
        throw e;
    }

    // services/memory/write.ts owns the record shape, the ceilings, the archive guard, the provenance
    // stamp and everything a write sets off. The write is on the version read, and a write made in
    // between (an agent's cap, POST /v1/ai/settings) is read again and merged into, so it stays.
    let stored = record;
    let written: Awaited<ReturnType<typeof writeMemoryRecord>> | null = null;
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
        if (attempt > 0) stored = await readSettings();
        // A field the owner changed after the proposal is not replaced: the answer is a new proposal
        // (settings-proposal.ts). The owner in person confirms their own change, which always applies.
        if (!caller.inPerson && seen !== undefined && seen !== stateDigest(shown((stored?.value ?? {}) as Record<string, unknown>))) {
            const again = await operatorAiConfig(deps, caller, { ...input, confirm_token: undefined });
            return again.ok ? { ok: true, data: { refused: PROPOSAL_REFUSAL, ...again.data } } : again;
        }
        const merged: Record<string, unknown> = { ...((stored?.value ?? {}) as Record<string, unknown>) };
        if (proposed.daily_budget_usd !== undefined) merged.daily_budget_usd = proposed.daily_budget_usd;
        if (proposed.model !== undefined) merged.model = proposed.model;
        if (proposed.reasoning_model !== undefined) merged.reasoningModel = proposed.reasoning_model;
        if (proposed.execution_model !== undefined) merged.executionModel = proposed.execution_model;
        if (proposed.app_allowlist !== undefined) merged.app_allowlist = proposed.app_allowlist;
        written = await writeMemoryRecord(deps, { ...caller.principalView, targetGaii: ownerGhii }, {
            key: AI_SETTINGS_KEY,
            value: merged,
            visibility: stored?.visibility ?? 'private',
            tags: stored?.tags ?? ['openrouter'],
            pipeline: input.pipeline,
            ownerScoped: true,
            expectedVersion: stored?.version ?? 0,
            // The word the owner ticked for this, rather than a memory:write nobody was asked about.
            authorisingScope: 'memory:write-reserved',
        });
        if (written.ok || written.code !== 'VERSION_CONFLICT') break;
    }
    if (!written?.ok) {
        return written
            ? { ok: false, status: written.status, code: written.code, message: written.message }
            : { ok: false, status: 409, code: 'VERSION_CONFLICT', message: 'The AI settings could not be written.' };
    }
    logger.info(`Operator ai-config applied for ${caller.ownerName}`, { by: agentGaii, fields: Object.keys(diff) });
    await recordAiSettingsApplied(storage, ownerGhii, caller.inPerson ? null : agentGaii, changedWord(diff));
    return { ok: true, data: { mode: 'applied', applied: diff } };
}
