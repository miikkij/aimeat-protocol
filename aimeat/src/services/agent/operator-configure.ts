/**
 * @file src/services/agent/operator-configure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent configures a same-owner agent (display name, description, mode, tags, scopes,
 *   clearance) PROPOSE-THEN-CONFIRM: without a confirm token nothing is applied and the answer is the
 *   current state, the proposed state, the diff and a single-use token bound to exactly that change;
 *   with the token the change is applied. The node MCP tool aimeat_operator_agent_configure and
 *   POST /v1/agents/:name/configure (the CLI and connector tool) both run this, so the two surfaces
 *   decide alike; the CLI applied each field at once through the per-field routes until 2026-12-15
 *   (the developer's decision of that day: the CLI works like MCP).
 *
 *   Moved unchanged out of the MCP tool in src/mcp/operator-config.ts; the rules it holds (scope
 *   changes only narrow and clearance is only lowered unless the caller holds agent:permissions-add, the
 *   profile vocabulary of services/agent/profile-write.ts) are explained where they are applied.
 * @structure operatorAgentConfigure(deps, who, input) · OperatorConfigureResult
 * @version-history
 *   2026-12-25 — `purchase_limit` reads or sets the agent's daily purchase limit (security review, item E2.4).
 *   2026-12-24 — The comments name the rules for passing on agent:permissions-add and for raising a
 *     clearance (security review, item 50.5e; Jouni, 2026-12-24).
 *   2026-12-22 — An empty name or description and none are one value in the diff, the token and the write.
 *   2026-12-22 — Every field of a confirmed proposal is compared in the write itself, in one write
 *     (setAgentProfile against): two proposals confirmed side by side both applied, because only the
 *     scopes were compared there.
 *   2026-12-22 — The confirm token holds the state the proposal showed: a field changed in between is not
 *     replaced, and the answer is a new proposal with `refused` (security review portion 31, F-f37e6fda39).
 *   2026-12-21 — A connector anchor's refusals (AGENT_IS_ANCHOR, ANCHOR_TAG_RESERVED) answer 409, as on
 *     the per-field routes, instead of the default 400.
 *   2026-12-16 — A proposed scope list is asked the rules every whole-list writer asks
 *     (profile-write.ts agentScopeListRefusal), at the proposal and at the write: an agent an
 *     organisation's identity provider connected gets no permission its groups do not give (403
 *     ORGANISATION_MANAGED, naming the withheld words), as PATCH /v1/agents/:name/scopes refuses it
 *     (security review portion 18, remark 6).
 *   2026-12-16 — The scope addition rule is asked again on the list stored when the write lands
 *     (setAgentProfile scopeRule), so a confirm never puts back a word the owner removed after the check
 *     read the agent; the refusal is SCOPE_ADDITION_REFUSED as at the check (security review portion 18,
 *     coherence C4).
 *   v1.0.0 — 2026-12-15 — Initial: the MCP tool's handler body, moved unchanged, for both surfaces.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord } from '../../storage/interface.js';
import { mintConfirmToken, verifyConfirmToken, stateDigest, ConfirmTokenError } from '../operator-record/confirm.js';
import { logger } from '../../utils/logger.js';
import { checkScopeAddition, recordScopeAddition } from './scope-add.js';
import { normaliseAgentProfile, loadSameOwnerAgent, setAgentProfile, agentScopeListRefusal, type AgentProfileFields, type AgentWriteRefusal } from './profile-write.js';
import type { CallerContext } from '../caller-context.js';
import { isOperatorServiceAgent } from '../operator-services-record/agent-check.js';
import { recordClearanceChange, setAgentClearance } from './clearance.js';
import { readAgentPurchaseLimit, setAgentPurchaseLimit } from './purchase-limit.js';
import type { AgentProfileState } from '../../storage/repositories/agent.repository.js';

const CONFIGURE_ACTION = 'agent_configure';

/** Why a confirmed change was not applied, beside the new proposal; the code of services/ai/settings-proposal.ts. */
const CHANGED_SINCE_PROPOSAL = Object.freeze({
    code: 'CHANGED_SINCE_PROPOSAL',
    message: 'Nothing was changed. The agent changed after this change was proposed, so what the owner approved is out of date. '
        + 'This is a new proposal against the agent as it is now: show it to the owner, and confirm it with its own confirm_token.',
});

interface AgentConfigChange {
    display_name?: string;
    description?: string;
    mode?: string;
    tags?: string[];
    scopes?: string[];
    /** The highest classification label the agent may read; null = no limit (plan doc-mvdipuyqraas L2). */
    clearance?: string | null;
}

export interface OperatorConfigureInput extends Omit<AgentConfigChange, 'clearance'> {
    agent_name: string;
    clearance?: string | null;
    confirm_token?: string;
    /** The agent's daily purchase limit in one currency, alone; with neither field the answer is the limits. */
    purchase_limit?: { currency?: string; per_day?: number | null };
}

/** Done, with the answer; or refused, with the code (empty for the two texts the MCP tool always gave bare). */
export type OperatorConfigureResult =
    | { ok: true; data: Record<string, unknown> }
    | { ok: false; status: number; code: string; message: string };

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

/** A field's value as every compare of this flow reads it: an empty text and none are one value. */
const valueOf = (view: AgentConfigChange, key: keyof AgentConfigChange): unknown => view[key] || null;

function diffOf(current: AgentConfigChange, proposed: AgentConfigChange): Record<string, { from: unknown; to: unknown }> {
    const diff: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of Object.keys(proposed) as Array<keyof AgentConfigChange>) {
        if (proposed[key] === undefined) continue;
        if (JSON.stringify(valueOf(current, key)) !== JSON.stringify(valueOf(proposed, key))) {
            diff[key] = { from: current[key], to: proposed[key] };
        }
    }
    return diff;
}

/** A refusal: the HTTP status a route answers for its code. */
function refuse(code: string, message: string, status?: number): OperatorConfigureResult {
    const s = status ?? (/NOT_FOUND/.test(code) ? 404 : /^(AGENT_IS_ANCHOR|ANCHOR_TAG_RESERVED)$/.test(code) ? 409 : /DENIED|REFUSED|FORBIDDEN|REQUIRED|NOT_ALLOWED|ORGANISATION_MANAGED/.test(code) ? 403 : 400);
    return { ok: false, status: s, code, message };
}

/** Split a writer's `CODE: message` answer the way the MCP tool wrote it. */
const coded = (code: string, message: string, status?: number) => refuse(code, message, status);

/** A refusal's message, with the permissions an organisation withholds named, as scope additions name theirs. */
const withheldText = (r: AgentWriteRefusal): string => {
    const withheld = (r.details?.withheld as string[] | undefined) ?? [];
    return `${r.message}${withheld.length ? ` Withheld: ${withheld.join(', ')}.` : ''}`;
};

export async function operatorAgentConfigure(
    deps: { storage: Storage; config: AimeatConfig },
    who: { agentGaii: string; callerOwner: string | null; caller: () => CallerContext },
    input: OperatorConfigureInput,
): Promise<OperatorConfigureResult> {
    const { storage, config } = deps;
    const { agentGaii, callerOwner, caller } = who;
    const { agent_name, display_name, description, mode, tags, scopes, clearance, confirm_token, purchase_limit } = input;
    if (!callerOwner) return refuse('', 'Could not resolve the calling agent\'s owner', 400);
    // The daily purchase limit is a record of the owner's, not a field of the agent: read or set on its
    // own, at once, by the rule PUT /v1/agents/:name/purchase-limit asks (./purchase-limit.ts).
    if (purchase_limit !== undefined) {
        if ([display_name, description, mode, tags, scopes, clearance, confirm_token].some(v => v !== undefined)) {
            return refuse('INVALID_INPUT', 'Send purchase_limit alone: it is set at once, and the other fields are proposed first. Nothing was changed.');
        }
        const who = caller();
        const read = purchase_limit.currency === undefined && purchase_limit.per_day === undefined;
        if (read && !who.has('commerce:buy')) return refuse('SCOPE_DENIED', 'Reading a daily purchase limit needs the permission commerce:buy.');
        const r = read ? await readAgentPurchaseLimit(deps, who, agent_name) : await setAgentPurchaseLimit(deps, who, agent_name, purchase_limit);
        return r.ok ? { ok: true, data: { mode: read ? 'read' : 'applied', purchase_limit: r.view } } : refuse(r.code, r.message, r.status);
    }
    // One target resolution, the writer's: a bare name becomes a GAII under the CALLER's
    // own owner, and anything already GAII-shaped has to survive the ownership check below
    // before it is read or written. Both doors resolve a name the same way now.
    const target = await loadSameOwnerAgent({ storage, config }, callerOwner, agent_name, '');
    if (!target.ok) return refuse('', `No agent "${agent_name}" under owner ${callerOwner}`, 404);
    const { gaii: targetGaii, agent } = target;

    const proposed: AgentConfigChange = {};
    if (display_name !== undefined) proposed.display_name = display_name;
    if (description !== undefined) proposed.description = description;
    if (mode !== undefined) proposed.mode = mode;
    if (tags !== undefined) proposed.tags = tags;
    if (scopes !== undefined) proposed.scopes = scopes;
    if (clearance !== undefined) proposed.clearance = clearance === '' ? null : clearance;
    if (Object.keys(proposed).length === 0) {
        return { ok: true, data: { agent: agent_name, current: currentView(agent), diff: {}, note: 'Nothing proposed — pass the fields to change.' } };
    }

    // Privilege guard: scope changes may only narrow, asked at propose time too, so a widening
    // proposal is refused before it can be shown as approvable. There is no escape hatch for a target
    // holding '*' (an agent could otherwise propose ['*','memory:write-reserved'] for itself and
    // confirm it in the next call, because the confirm token binds to the caller); coverage is
    // utils/scope-coverage.ts. An addition passes only on the rule PATCH /v1/agents/:name/scopes asks
    // (services/agent/scope-add.ts): the caller holds agent:permissions-add and adds words it holds
    // itself, that one included, never to itself.
    let scopesAdded: string[] = [];
    let adder: Parameters<typeof checkScopeAddition>[0] | null = null;
    if (proposed.scopes) {
        const c = caller();
        adder = { gaii: c.principal, scopes: c.scopes, inPerson: c.inPerson,
            operatorService: !c.inPerson && await isOperatorServiceAgent(storage, config, c.principal) };
        const check = checkScopeAddition(adder, agent, proposed.scopes);
        if (!check.ok) {
            const asked = (check.details.added as string[] | undefined) ?? [];
            return coded(check.code, `${check.message}${asked.length ? ` Asked to add: ${asked.join(', ')}.` : ''}`);
        }
        scopesAdded = check.added;
    }

    // The field vocabulary is services/agent/profile-write.ts, and it runs HERE as well as on the
    // write, so a malformed tag or an empty scope list is refused before a token is minted and the
    // diff the owner reads is the value that will be stored. The token binds to the normalised form.
    const normalised = normaliseAgentProfile(config, profileFieldsOf(proposed));
    if (!normalised.ok) return coded(normalised.code, normalised.message);
    // The rules every writer of a whole list asks (profile-write.ts agentScopeListRefusal): a required
    // operator service's agent keeps its entry's words, and an agent an organisation manages gets no
    // word its groups do not give. Asked here as well as at the write, so a refused list is never shown
    // as approvable (security review portion 18, remark 6).
    if (normalised.updates.defaultScopes) {
        const refused = await agentScopeListRefusal({ storage, config }, agent, normalised.updates.defaultScopes);
        if (refused) return coded(refused.code, withheldText(refused));
    }

    // The clearance has its own writer and its own rules (services/agent/clearance.ts): an agent
    // sets another agent's, never its own, and raises or removes it only with agent:permissions-add.
    // Asked at propose time too, as a dry run, so a refused change is never shown as approvable.
    if (proposed.clearance !== undefined) {
        const check = await setAgentClearance({ storage, config }, caller(), agent_name, proposed.clearance, { dryRun: true });
        if (!check.ok) return coded(check.code, check.message, check.status);
    }
    if (normalised.updates.tags !== undefined) proposed.tags = normalised.updates.tags;

    const current = currentView(agent);
    const diff = diffOf(current, proposed);
    if (Object.keys(diff).length === 0) {
        return { ok: true, data: { agent: agent_name, current, diff, note: 'Proposed values equal current state — nothing to apply.' } };
    }

    /** What the proposal is made against: the fields it changes, as the agent has them. */
    const shown = (view: AgentConfigChange) =>
        Object.fromEntries((Object.keys(proposed) as Array<keyof AgentConfigChange>).map(k => [k, valueOf(view, k)]));
    // PROPOSE: no token -> the plan and a token bound to this exact payload and to the state it shows.
    if (!confirm_token) {
        const token = await mintConfirmToken(agentGaii, CONFIGURE_ACTION, { targetGaii, proposed }, shown(current));
        return { ok: true, data: {
            mode: 'proposal',
            agent: agent_name,
            current,
            proposed,
            diff,
            confirm_token: token,
            expires_in_seconds: 600,
            instructions: 'Show this diff to the owner. To apply EXACTLY this change, call the tool again with the same arguments plus confirm_token. Any change to the arguments invalidates the token.',
        } };
    }

    // CONFIRM: verify the token binds to this exact payload, then apply.
    let seen: string | undefined;
    try {
        seen = await verifyConfirmToken(confirm_token, agentGaii, CONFIGURE_ACTION, { targetGaii, proposed });
    } catch (e) {
        if (e instanceof ConfirmTokenError) return coded(e.code, e.message, 400);
        throw e;
    }
    // A field that changed after the proposal is not replaced: the answer is a new proposal. The owner in
    // person confirms their own change, which always applies (as services/operator-ai/operator-ai-config.ts).
    const bound = seen !== undefined && !caller().inPerson;
    const proposeAgain = async (): Promise<OperatorConfigureResult> => {
        const again = await operatorAgentConfigure(deps, who, { ...input, confirm_token: undefined });
        return again.ok ? { ok: true, data: { refused: CHANGED_SINCE_PROPOSAL, ...again.data } } : again;
    };
    if (bound && seen !== stateDigest(shown(current))) return proposeAgain();

    // ONE implementation: services/agent/profile-write.ts owns the same-owner check, the field rules
    // and the Hello Integration step-list re-derive a mode change owes, as PATCH /v1/agents/:name/tags
    // and /mode do.
    const profile = profileFieldsOf(proposed);
    // A proposal another agent confirms is one write of every field, made only while each field it names
    // still holds the value the owner was shown, so of two confirmed side by side one applies.
    const against = bound ? {
        shown: {
            ...profileFieldsOf(shown(current) as AgentConfigChange) as AgentProfileState,
            ...(proposed.clearance !== undefined ? { clearance: current.clearance } : {}),
        },
        ...(proposed.clearance !== undefined ? { clearance: proposed.clearance } : {}),
    } : undefined;
    let after = agent;
    if (against || Object.keys(profile).length > 0) {
        // The caller's identity goes along, so a mode change an agent makes is shown to the owner.
        // The addition rule is asked again on the list stored when the write lands, so a word the owner
        // removed after the check above read the agent is not put back (security review portion 18, C4).
        const wanted = proposed.scopes;
        const scopeRule = adder && wanted
            ? (held: readonly string[]): AgentWriteRefusal | null => {
                // The list changed after the check above read it: the same new proposal.
                if (bound && stateDigest([...held]) !== stateDigest(current.scopes)) {
                    return { ok: false, code: 'CHANGED_SINCE_READ', message: CHANGED_SINCE_PROPOSAL.message };
                }
                const again = checkScopeAddition(adder!, { ...agent, defaultScopes: [...held] }, wanted);
                if (again.ok) { scopesAdded = again.added; return null; }
                const asked = (again.details.added as string[] | undefined) ?? [];
                return { ok: false, code: again.code as AgentWriteRefusal['code'],
                    message: `${again.message}${asked.length ? ` Asked to add: ${asked.join(', ')}.` : ''}` };
            }
            : undefined;
        const outcome = await setAgentProfile({ storage, config }, callerOwner, agent_name, profile, agentGaii, scopeRule, against);
        if (!outcome.ok) return outcome.code === 'CHANGED_SINCE_READ' ? proposeAgain() : coded(outcome.code, withheldText(outcome));
        after = outcome.agent;
    }
    if (against && 'clearance' in diff) recordClearanceChange(caller(), targetGaii, current.clearance ?? null, proposed.clearance ?? null);
    else if (proposed.clearance !== undefined && 'clearance' in diff) {
        const set = await setAgentClearance({ storage, config }, caller(), agent_name, proposed.clearance);
        if (!set.ok) return coded(set.code, set.message, set.status);
        after = set.agent;
    }
    // The owner reads every addition an agent made on the account feed and in the bell.
    if ('scopes' in diff) await recordScopeAddition({ storage, config }, agentGaii, after, scopesAdded);
    logger.info(`Operator-configure applied to ${targetGaii}`, { by: agentGaii, fields: Object.keys(diff) });
    return { ok: true, data: { mode: 'applied', agent: agent_name, applied: diff, current: currentView(after) } };
}
