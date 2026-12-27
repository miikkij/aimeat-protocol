/**
 * @file agent-onboarding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools for required Hello Integration onboarding. These tools expose
 *   the same agent lifecycle actions through the public /v1/mcp surface that the
 *   local connector bridge exposes through aimeat connect serve.
 * @structure
 *   - registerAgentOnboardingTools() -- registers onboarding status and step tools
 *   - buildOnboardingStatus() -- refreshes auto steps and returns next-step hints
 *   - confirmStepAsText() -- calls the shared step write and renders it as tool text
 * @usage
 *   import { registerAgentOnboardingTools } from './agent-onboarding.js';
 *   registerAgentOnboardingTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged, caller);
 * @version-history
 *   2026-12-16 — The step tools refuse the node's shared anonymous agent with AUTH_REQUIRED, as the REST
 *     step route does: every visitor holds its token (security review portion 20, F-f52e89ead2).
 *   2026-12-13 — aimeat_onboarding_identify_platform passes `identities` to the step, which stores them
 *     as claimed (services/onboarding/progress.ts).
 *   2026-11-13 — aimeat_onboarding_status reads through services/onboarding/onboarding-read.ts, the gate and
 *     reads GET /v1/agents/:name/onboarding calls; the group takes the session's caller for it
 *     (structure programme 2026-11, unit 2b).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.2.0 -- 2026-08-24 -- The status hints carry `stuck` (failed steps, or a pending
 *     accept_test_task whose task does not exist) via the shared buildStuckHint(); this surface
 *     never named support@operators before, and the REST route's hint fired only on 'failed'.
 *   v1.0.0 -- 2026-05-28 -- Add public MCP Hello Integration lifecycle tools
 *   v1.1.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.2.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.3.0 -- 2026-06-30 -- aimeat_onboarding_status enriches steps with descriptionText (resolved
 *     via DEFAULT_LOCALE) + howTo, and returns step_guide + summary (completable, next_required_step)
 *     so a connector drives each pending step deterministically. Also replicates the REST
 *     optional->skipped-on-completion pass so the two surfaces match. next_step prefers next required.
 *   v1.4.0 -- 2026-07-14 -- hints.test_task_id is now ALWAYS present when a test task exists (it was
 *     gated on task status, starving deterministic connectors that fill {test_task_id} from it).
 *   v1.5.0 -- 2026-08-11 -- The step write moved to services/onboarding-progress.ts, which POST
 *     /v1/agents/:name/onboarding/step/:id now calls too. The copy here did not re-run the
 *     auto-checkable steps after a step passed, so an agent finishing its last manual step through
 *     MCP could stay incomplete with everything else objectively passable. It does now.
 */

import { McpServer } from '@modelcontextprotocol/server';
import { confirmOnboardingStep } from '../services/onboarding/progress.js';
import { readOnboardingFor } from '../services/onboarding/onboarding-read.js';
import type { CallerContext } from '../services/caller-context.js';
import type { AimeatConfig } from '../config.js';
import type { OnboardingStepId } from '../models/agent-onboarding-schemas.js';
import { enrichSteps, buildStepGuide, buildOnboardingSummary, buildStuckHint } from '../services/onboarding/guide.js';
import { createT, DEFAULT_LOCALE } from '../i18n.js';
import type { Storage } from '../storage/interface.js';
import { parseGAII } from '../utils/gaii.js';
import { isAnonymousPrincipal, ANONYMOUS_PRINCIPAL_REFUSAL } from '../auth/anonymous-principal.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';

type ToolTextResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

function asText(value: unknown): ToolTextResult {
    return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}

function asError(message: string): ToolTextResult {
    // Wrap error messages as JSON so downstream MCP clients (Python crewai-tools,
    // aimeat connect call, shell pipelines) can parse the response uniformly --
    // before this, asError emitted raw text which made daemons crash with
    // `Expecting value: line 1 column 1 (char 0)` when they tried json.loads()
    // on the tool result.
    return { content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }], isError: true };
}

function getAgentName(agentGaii: string): string {
    return parseGAII(agentGaii)?.agent ?? agentGaii;
}

async function buildOnboardingStatus(agentGaii: string, storage: Storage, config: AimeatConfig, caller: CallerContext): Promise<Record<string, unknown>> {
    // The gate, the agent, the refreshed record and the test task are services/onboarding/onboarding-read.ts,
    // which GET /v1/agents/:name/onboarding calls too. The session is the agent itself, so the gate passes.
    const read = await readOnboardingFor({ storage, config }, caller.auth, agentGaii);
    if (!read.ok) {
        // Clearer signal than bare "Agent not found": when the caller is the
        // agent itself but the record is missing, the local token outlived a
        // server-side delete. Surface a recovery code so connectors can self-
        // diagnose without having to grep for substrings in the message.
        return {
            error: `Agent record for ${agentGaii} not found on this node. Re-run 'aimeat connect add' to re-register.`,
            code: 'AGENT_NOT_REGISTERED',
        };
    }

    // Reading the onboarding re-runs the auto-checked steps and may complete it — the same act on
    // both doors, so services/onboarding/progress.ts decides it (inside readOnboardingFor).
    if (!read.onboarding) return { onboarding: null, status: 'not_started' };
    const onboarding = read.onboarding;

    const pendingSteps = onboarding.steps.filter(step => step.status === 'pending');
    const testTaskStep = onboarding.steps.find(step => step.id === 'accept_test_task');
    const testTaskId = read.testTaskId;
    const hints: Record<string, unknown> = {};

    let testTaskFound = false;
    if (testTaskId) {
        // Driver contract: hints.test_task_id is ALWAYS present when a test task exists --
        // connectors fill the {test_task_id} placeholder from it, so gating it on a specific
        // task status starved them into calling propose_todos with an empty task id.
        hints.test_task_id = testTaskId;
        const task = read.testTask;
        testTaskFound = !!task;
        if (task?.status === 'active') {
            hints.test_task_active = true;
            hints.message = 'Your test task is active. Execute the todos and complete the task to finish Hello Integration.';
        } else if (task?.status === 'queued' && testTaskStep?.status === 'pending') {
            hints.message = 'Propose todos on your test task with aimeat_task_propose_todos to proceed with Hello Integration.';
        }
    }

    // Reachability summary + machine-readable guidance. next_step prefers the next required step
    // (not pendingSteps[0]) so a connector isn't steered into an optional step that never unblocks
    // completion. Drive each pending step via its howTo.tool/args; stop at summary.completable.
    const agentName = getAgentName(agentGaii);
    const summary = buildOnboardingSummary(onboarding.steps);
    if (pendingSteps.length > 0) hints.next_step = summary.next_required_step ?? pendingSteps[0].id;

    // Failed steps and the missing-test-task jam name who to ask (support@operators). Shared with
    // GET /v1/agents/:name/onboarding; this surface simply never carried the hint before.
    const testTaskMissing = testTaskStep?.status === 'pending' && (!testTaskId || !testTaskFound);
    const stuck = buildStuckHint(onboarding.steps, agentName, testTaskMissing);
    if (stuck) hints.stuck = stuck;

    const resolveText = createT(DEFAULT_LOCALE);
    const onboardingOut = {
        ...onboarding,
        steps: enrichSteps(onboarding.steps, resolveText, agentName),
    };
    const step_guide = buildStepGuide(onboarding.steps, agentName);

    return { onboarding: onboardingOut, step_guide, summary, hints };
}

/**
 * Confirm one step and render the answer as tool text. The work is
 * services/onboarding/progress.ts, shared with POST /v1/agents/:name/onboarding/step/:id; what
 * stays here is the wording an MCP client reads and the resource-updated signal.
 */
async function confirmStepAsText(
    agentGaii: string,
    stepId: OnboardingStepId,
    body: Record<string, unknown>,
    storage: Storage,
    emitResourceUpdated: (agentGaii: string, uri: string) => void,
): Promise<ToolTextResult> {
    // The node's shared anonymous agent reports no platform, model or step: every visitor holds its
    // token, so one visitor's report would be the shared agent's for all, as POST
    // /v1/agents/:name/onboarding/step/:id refuses it (mayActOnAgent; security review portion 20, F-f52e89ead2).
    if (isAnonymousPrincipal({ sub: agentGaii })) return asError(`AUTH_REQUIRED: ${ANONYMOUS_PRINCIPAL_REFUSAL}`);
    const outcome = await confirmOnboardingStep(storage, agentGaii, stepId, body);
    if (!outcome.ok) return asError(outcome.message);
    if (outcome.alreadyPassed) return asText({ step: outcome.step, message: 'Step already passed' });

    emitResourceUpdated(agentGaii, `aimeat://agents/${getAgentName(agentGaii)}/onboarding`);

    return asText({
        step: outcome.step,
        progress: outcome.progress,
        total: outcome.total,
        completed: !!outcome.completed,
        readinessScore: outcome.completed?.readinessScore,
        readinessLevel: outcome.completed?.readinessLevel,
        ...(outcome.testTaskAutoStarted
            ? { next_action: 'Test task auto-started. Execute the todos now and then complete the task.' }
            : {}),
        // The step count can drop here (13 → 4), and an unexplained drop reads like lost progress.
        ...(outcome.modeSetTo
            ? {
                mode_set_to: outcome.modeSetTo,
                mode_note: `The platform you reported runs in your own environment, so this agent is now in ${outcome.modeSetTo} mode and its Hello Integration is the ${outcome.total}-step flow. The steps that assume a node-resident runtime (delivery channel, telemetry, task queue) do not apply to you and have been removed rather than left to fail.`,
            }
            : {}),
    });
}

export function registerAgentOnboardingTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    emitResourceUpdated: (agentGaii: string, uri: string) => void,
    _emitResourceListChanged: (agentGaii: string) => void,
    /** The session's caller (services/caller-context.ts): the agent itself, for the onboarding read's gate. */
    caller: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();

    mcp.registerTool('aimeat_onboarding_status', { description: descriptionFor('aimeat_onboarding_status'), inputSchema: zodShapeFor('aimeat_onboarding_status'), annotations: annotationsFor('aimeat_onboarding_status') }, async () => {
        const status = await buildOnboardingStatus(agentGaii, storage, config, caller());
        if (status.error) return asError(String(status.error));
        emitResourceUpdated(agentGaii, `aimeat://agents/${getAgentName(agentGaii)}/onboarding`);
        return asText(status);
    });

    mcp.registerTool('aimeat_onboarding_identify_platform', { description: descriptionFor('aimeat_onboarding_identify_platform'), inputSchema: zodShapeFor('aimeat_onboarding_identify_platform'), annotations: annotationsFor('aimeat_onboarding_identify_platform') }, async ({ platform, platform_version, model, identities }) =>
        confirmStepAsText(agentGaii, 'identify_platform', { platform, platform_version, model, ...(identities !== undefined ? { identities } : {}) }, storage, emitResourceUpdated));

    mcp.registerTool('aimeat_onboarding_confirm_skill_installed', { description: descriptionFor('aimeat_onboarding_confirm_skill_installed'), inputSchema: zodShapeFor('aimeat_onboarding_confirm_skill_installed'), annotations: annotationsFor('aimeat_onboarding_confirm_skill_installed') }, async ({ platform, version }) =>
        confirmStepAsText(agentGaii, 'install_skill', { platform, version }, storage, emitResourceUpdated));

    mcp.registerTool('aimeat_onboarding_confirm_directives_read', { description: descriptionFor('aimeat_onboarding_confirm_directives_read'), inputSchema: zodShapeFor('aimeat_onboarding_confirm_directives_read'), annotations: annotationsFor('aimeat_onboarding_confirm_directives_read') }, async ({ confirmed }) =>
        confirmStepAsText(agentGaii, 'read_directives', { confirmed: confirmed ?? true }, storage, emitResourceUpdated));

    mcp.registerTool('aimeat_onboarding_declare_services', { description: descriptionFor('aimeat_onboarding_declare_services'), inputSchema: zodShapeFor('aimeat_onboarding_declare_services'), annotations: annotationsFor('aimeat_onboarding_declare_services') }, async ({ services }) =>
        confirmStepAsText(agentGaii, 'declare_services', { services: services ?? [] }, storage, emitResourceUpdated));
}
