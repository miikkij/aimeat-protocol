/**
 * @file src/services/agent/profile-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writing the owner-managed and self-reported fields of an agent record: tags, mode,
 *   capabilities, and the platform an agent reports about itself.
 *
 *   Every one of these existed twice, once in an HTTP handler and once in an MCP tool, and each
 *   pair had drifted:
 *
 *   - Capabilities. PUT /v1/agents/:name/capabilities stopped folding languages into the domain
 *     list in May 2026 and gave them their own field; aimeat_agent_capabilities_report kept
 *     pushing "Language: fi" into domainCapabilities and never wrote `languages`, so an agent that
 *     onboarded through MCP had a polluted domain list and read as speaking nothing everywhere the
 *     UI shows languages.
 *   - Mode. PATCH /v1/agents/:name/mode re-derives the Hello Integration step list when the new
 *     mode has a different flow, so a crew that self-sets task-runner sees 7/7 instead of 7/16.
 *     The comment on that code names aimeat_agent_mode_set as the caller it was written for, and
 *     aimeat_agent_mode_set was the one door that did not have it.
 *   - Tags. The tool accepted a bare agent name only; the route also accepted a full GAII.
 *
 *   The cost of leaving them apart is paid by whoever fixes the next one: three write sites for one
 *   record, and no way to tell from either which of them is current.
 * @structure
 *   - AgentWriteOutcome: a stored record or a refusal code each surface renders its own way
 *   - normaliseAgentProfile(): the field vocabulary (tags, mode, scopes, name, description)
 *   - setAgentTags() / setAgentMode() / setAgentConsoleUrl(): same-owner gated writes on a sibling
 *   - setAgentProfile(): several of those fields in one write, for the operator configure tool
 *   - syncOnboardingFlowToMode(): re-derive the Hello Integration steps after a mode change
 *   - setAgentCapabilities(): validated capability self-report
 *   - recordSelfReportedPlatform(): the platform/model stamp written by the identify_platform step
 *   - requiredAgentFence(): the refusal for a required operator service's agent, shared by the setters
 *   - normaliseScopeList(): the one normaliser of a replacement scope list (configure and PATCH scopes)
 *   - agentScopeListRefusal(): the required-service and organisation rules every whole-list writer asks
 * @usage
 *   const outcome = await setAgentMode({ storage, config }, req.auth!.owner, name, req.body?.mode);
 *   if (!outcome.ok) return renderRefusal(outcome.code, outcome.message);
 * @version-history
 *   2026-12-26 — An unlisted agent hidden from the caller's account is not found (known/agent.ts knownAgent).
 *   2026-12-25 — A platform reported with no version clears the version of another platform, on both backends
 *     (security review portion 58, coherence remark 4).
 *   2026-12-24 — AgentWriteRefusal carries AGENT_STOPPED (security review, item 50.5c).
 *   2026-12-23 — A new scope list is noted in the owner's "Allow always" record as this agent's own
 *     (services/ai-standing/settings.ts; security review portion 38).
 *   2026-12-22 — setAgentProfile takes `against`: a confirmed proposal is one write, on the values the
 *     owner was shown, so two confirmed side by side do not both apply (security review portion 31).
 *   2026-12-21 — agentScopeListRefusal keeps a connector's anchor at its two words for every whole-list
 *     writer (the configure route widened one), and setAgentTags and setAgentProfile refuse adding or
 *     removing the anchor tag (an agent hid itself from its owner's list by tagging itself; change
 *     prover, 2026-12-21; ./anchor.ts).
 *   2026-12-16 — resolveAgentTarget calls agentGaiiFromIdentifier (utils/gaii.ts) instead of a copy of
 *     its expression; same identity (security review portion 20, coherence remark 2).
 *   2026-12-16 — normaliseScopeList is exported and PATCH /v1/agents/:name/scopes calls it, so both
 *     surfaces hold a list to 200 words of at most 64 characters (it was 50 here, none there; the
 *     owner's editor saves up to 68 and more). agentScopeListRefusal: setAgentProfile asks the
 *     organisation-managed rule beside the required-service one, so the configure surfaces refuse a
 *     permission an organisation's groups do not give, as PATCH scopes did (security review portion 18,
 *     remarks 6 and 7).
 *   2026-12-16 — setAgentProfile writes a scope list only over the list stored when the write lands
 *     (services/scope/list-swap.ts changeScopeList) and asks the caller's rule (`scopeRule`) on that
 *     list, before any other field, so the configure route and aimeat_operator_agent_configure never
 *     put back a word the owner removed after the caller's check (security review portion 18,
 *     coherence C4). A refusal from the rule passes through with its code.
 *   2026-12-15 — setAgentProfile takes the caller's identity, as setAgentMode does: the required-service
 *     fence asks it, and an agent's mode change is shown to the owner (it was not, on the configure tool).
 *   2026-11-26 — setAgentRuntimeSource takes the caller's principal and is fenced for a required operator
 *     service's agent like the other setters (operator services review, S10).
 *   2026-11-26 — requiredAgentFence and the OPERATOR_SERVICE_REQUIRED code: the person and their other agents
 *     do not change the mode, the run mode or the entry's words of an agent an operator service made
 *     required (services/operator-services-record/required.ts; operator services phase 2).
 *   2026-11-15 — The mode-change notice opens the agent's card (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   2026-11-13 — VALID_MODES comes from models/agent-onboarding-schemas.ts, not from a route file
 *     (structure programme 2026-11, unit 4).
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   2026-10-27 — setAgentMode takes the caller's principal; when an agent changes an agent's mode, or
 *     its own platform report moves it to workstation, the owner gets a notice naming the agent
 *     (secaudit2026oct26, goals:person-step-answer-via-self-set-workstation-mode; decision 2026-10-27).
 *   2026-10-23 — setAgentRuntimeSource takes `llm: 'local'`, a model on the crew's own machine (plan
 *     doc-mvlftkh9zmc9, C3.4).
 *   2026-10-15 — setAgentCapabilities verifies an mcp-type capability only when it names a server the node
 *     knows for the owner; the name alone made it verified (feature-list audit 74).
 *   v1.5.1 -- 2026-10-05 -- The node's scope ceiling is exceedsCeiling (utils/scope-coverage.ts; secaudit 2026-10, C3).
 *   v1.5.0 -- 2026-10-02 -- setAgentRuntimeSource takes `llm` ('node' | 'machine'): where the crew's
 *     model calls go, which the own-key answer reads per agent (services/ai/own-key-coverage.ts).
 *   v1.4.0 -- 2026-09-06 -- A scope change here also pushes scopes_changed to a live tunnel. The MCP
 *     tool list was the only thing being told; a connector holds a token the node pinned at attach
 *     and went on being authorized by the old permissions.
 *   v1.3.1 -- 2026-09-05 -- Notifies MCP through mcp/resource-events.ts, the leaf, not mcp/index.ts,
 *     which assembles the registry that imports services back (a cycle the dependency cruiser refuses).
 *   v1.3.0 -- 2026-08-13 -- setAgentConsoleUrl(): where the agent's HOST manages it. An agent created
 *     from a chat runs in a fleet runtime the node has never heard of, so the person is told it is
 *     running and has nowhere to go and look at it. Same-owner gated like tags and mode, because the
 *     party that knows the address is usually the sibling that created the agent, not a person.
 *   v1.2.0 -- 2026-08-11 -- recordSelfReportedPlatform() also sets the mode the reported platform
 *     implies (workstation), because an agent in the user's own tool cannot pass configure_delivery
 *     and was left at a checklist that never completes. Only an unchosen mode is overwritten.
 *   v1.1.0 -- 2026-08-11 -- setAgentProfile() and normaliseAgentProfile(), for the multi-field write
 *     aimeat_operator_agent_configure was making on its own. That tool wrote tags verbatim where
 *     this file trims, lowercases, de-duplicates and caps them; it wrote a mode without re-deriving
 *     the Hello Integration step list; and it accepted an empty scope list, which PATCH
 *     /v1/agents/:name/scopes refuses. The tag and mode rules are the ones already here; the scope
 *     and length rules are read from the doors that state them (management.ts and the registration
 *     schema), so this file is now where an agent record's field vocabulary lives.
 *   v1.0.0 -- 2026-08-11 -- Extracted from routes/agent-capabilities.ts,
 *     routes/agents/profile-metadata.ts, mcp/agent-capabilities.ts and mcp/agent-management.ts
 *     (August 2026 MCP audit, step 8).
 */
import type { AimeatConfig } from '../../config.js';
import type { AgentRecord, AgentTechnicalCapability, Storage } from '../../storage/interface.js';
import type { AgentProfileState } from '../../storage/repositories/agent.repository.js';
import { agentGaiiFromIdentifier, ownerGhiiOf } from '../../utils/gaii.js';
import { requireUsableServer } from '../mcp-client/registry.js';
import { emitChange } from '../event-bus.js';
import { nodeContext } from '../node/context.js';
import { emitToolListChanged } from '../resource-events.js';
import { deriveStepsForMode, VALID_MODES } from '../../models/agent-onboarding-schemas.js';
import { AgentCapabilitiesUpdateSchema } from '../../models/agent-capabilities-schemas.js';
import { inferModeFromPlatform } from './platform-detector.js';
import { logger } from '../../utils/logger.js';
import { exceedsCeiling } from '../../utils/scope-coverage.js';
import { notify } from '../notify.js';
import { requiredAgentRefusal, requiredScopeRefusal, OPERATOR_SERVICE_REQUIRED_CODE } from '../operator-services-record/required.js';
import { changeAgentScopesByHand, noteChangedByHand } from '../ai-standing/settings.js';
import { organisationManagedRefusal } from '../sso-record/scopes.js';
import { anchorScopeListRefusal, anchorTagRefusal } from '../agent-record/anchor.js';
import { knownAgent } from '../known/agent.js';

export interface AgentWriteDeps {
    storage: Storage;
    config: AimeatConfig;
}

/** A refusal carries a code so HTTP can pick a status and a translated message of its own. */
export interface AgentWriteRefusal {
    ok: false;
    code: 'AGENT_NOT_FOUND' | 'ACCESS_DENIED' | 'INVALID_INPUT' | 'UPDATE_FAILED' | 'PERSON_REQUIRED' | typeof OPERATOR_SERVICE_REQUIRED_CODE
        // A caller's scope rule (setAgentProfile scopeRule), from services/agent/scope-add.ts.
        | 'SCOPE_ADDITION_REFUSED' | 'SCOPE_NOT_HELD'
        // The caller is an agent that is stopped, and asks to start one a stop-all holds (./stop.ts).
        | 'AGENT_STOPPED'
        // An agent an organisation's identity provider connected (services/sso-record/scopes.ts).
        | 'ORGANISATION_MANAGED'
        // A connector's anchor: its permission list stays, and its tag is the anchor route's (./anchor.ts).
        | 'AGENT_IS_ANCHOR' | 'ANCHOR_TAG_RESERVED'
        // A field the caller showed the owner changed before the write (setAgentProfile against).
        | 'CHANGED_SINCE_READ';
    message: string;
    /** For ORGANISATION_MANAGED: `withheld`, the permissions the organisation's groups do not give. */
    details?: Record<string, unknown>;
}

export type AgentWriteOutcome = { ok: true; agent: AgentRecord } | AgentWriteRefusal;

/**
 * The fence for an agent an operator service made required (services/operator-services-record/required.ts):
 * the person and their other agents may not change how it runs; `what` names the change in the
 * refusal. The agent itself is not fenced (a runtime sets its own mode at start), and neither is any
 * agent that is not a required service's. HTTP renders the code as 403.
 */
export async function requiredAgentFence(
    deps: AgentWriteDeps, gaii: string, callerPrincipal: string | undefined, what: string,
): Promise<AgentWriteRefusal | null> {
    if (callerPrincipal === gaii) return null;
    const refused = await requiredAgentRefusal(deps.storage, deps.config, gaii, what);
    return refused ? { ok: false, code: refused.code, message: refused.message } : null;
}

// Colons are allowed so faceted tags (source:crewai, role:researcher) validate and compose
// with aimeat_discover's `tags` CSV filter; '@' stays excluded to keep tags distinct from GAII.
const TAG_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/;
const MAX_TAGS = 20;

// The bounds the rest of the node states for these fields. Scopes: a non-array or an empty list is
// refused, and a permission word is at most 64 characters, as models/schemas.ts caps a registration
// request. The count is not registration's 50: the owner's permission editor saves every word it has
// a box for (68 on 2026-12-16, plus the words outside the wildcard), so PATCH /v1/agents/:name/scopes,
// which takes this list too, holds a list to 200 words, past any list the editor makes and far short
// of a record grown without bound (security review portion 18, remark 7). Name and description: the
// registration schema is the only code path that ever bounded them, because nothing but this file
// writes them again afterwards.
const MAX_SCOPES = 200;
const MAX_SCOPE_LENGTH = 64;
const MAX_DISPLAY_NAME = 128;
const MAX_DESCRIPTION = 10_000;
const MAX_CONSOLE_URL = 2048;

/**
 * Resolve what a caller named into a GAII under the caller's OWN owner. A bare name is built into
 * a GAII; a full GAII is taken as given and then has to survive the same-owner check below, which
 * is what stops a caller naming someone else's agent.
 */
export function resolveAgentTarget(config: AimeatConfig, callerOwner: string, identifier: string): string {
    return agentGaiiFromIdentifier(identifier, callerOwner, config.nodeId);
}

/**
 * Load the target agent and refuse unless it belongs to the caller's owner. Exported for
 * aimeat_operator_agent_configure, which reads the agent before its confirm step (2026-11-13).
 */
export async function loadSameOwnerAgent(
    deps: AgentWriteDeps,
    callerOwner: string,
    identifier: string,
    accessDeniedMessage: string,
): Promise<{ ok: true; gaii: string; agent: AgentRecord } | AgentWriteRefusal> {
    const gaii = resolveAgentTarget(deps.config, callerOwner, identifier);
    const agent = await knownAgent(deps, callerOwner, gaii);
    if (!agent) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };
    if (agent.owner !== callerOwner) return { ok: false, code: 'ACCESS_DENIED', message: accessDeniedMessage };
    return { ok: true, gaii, agent };
}

/**
 * Trim, lowercase, de-duplicate and cap a tag list. Empty entries are dropped; anything that fails
 * TAG_PATTERN refuses the whole call rather than being silently skipped, so a typo does not look
 * like it was accepted.
 */
function normaliseTags(rawTags: unknown): { ok: true; tags: string[] } | AgentWriteRefusal {
    if (!Array.isArray(rawTags)) {
        return { ok: false, code: 'INVALID_INPUT', message: 'tags must be an array of strings' };
    }

    const tags: string[] = [];
    for (const value of rawTags) {
        if (typeof value !== 'string') {
            return { ok: false, code: 'INVALID_INPUT', message: 'tags must be an array of strings' };
        }
        const tag = value.trim().toLowerCase();
        if (!tag) continue;
        if (!TAG_PATTERN.test(tag)) {
            return { ok: false, code: 'INVALID_INPUT', message: `Invalid tag: ${value}` };
        }
        if (!tags.includes(tag)) tags.push(tag);
    }
    if (tags.length > MAX_TAGS) {
        return { ok: false, code: 'INVALID_INPUT', message: `An agent can have at most ${MAX_TAGS} tags` };
    }
    return { ok: true, tags };
}

/** The mode vocabulary, from the route constants so there is one list. */
function normaliseMode(rawMode: unknown): { ok: true; mode: NonNullable<AgentRecord['mode']> } | AgentWriteRefusal {
    if (typeof rawMode !== 'string' || !(VALID_MODES as readonly string[]).includes(rawMode)) {
        return { ok: false, code: 'INVALID_INPUT', message: `mode must be one of: ${VALID_MODES.join(', ')}` };
    }
    return { ok: true, mode: rawMode as NonNullable<AgentRecord['mode']> };
}

/**
 * Check a replacement scope list against what the node allows an agent to hold.
 *
 * An empty list is refused, because an agent holding zero scopes has its whole tool surface
 * filtered away and no door left to fix itself through. The node ceiling is `config.maxAgentScopes`,
 * inert on a default node ('*') and the operator's answer on a restricted one. The one normaliser of
 * a replacement list: POST /v1/agents/:name/configure and aimeat_operator_agent_configure (through
 * normaliseAgentProfile) and PATCH /v1/agents/:name/scopes call it. A word past the ceiling comes back
 * with `exceeding`, so PATCH keeps its own code for it, INVALID_SCOPES (coherence remark 8), while the
 * configure surfaces keep INVALID_INPUT.
 */
export function normaliseScopeList(config: AimeatConfig, raw: unknown): { ok: true; scopes: string[] } | (AgentWriteRefusal & { exceeding?: string[] }) {
    if (!Array.isArray(raw) || raw.length === 0) {
        return { ok: false, code: 'INVALID_INPUT', message: 'scopes must be a non-empty array of strings' };
    }
    if (raw.length > MAX_SCOPES) {
        return { ok: false, code: 'INVALID_INPUT', message: `An agent can hold at most ${MAX_SCOPES} scopes` };
    }
    // A member that is not text gets the sentence PATCH /v1/agents/:name/scopes has always given for it
    // (test/e2e-account-doors.ts test 23 reads "must be a string").
    if (!raw.every((s: unknown) => typeof s === 'string')) {
        return { ok: false, code: 'INVALID_INPUT', message: 'Each scope must be a string' };
    }
    if (!raw.every((s: string) => s.length > 0 && s.length <= MAX_SCOPE_LENGTH)) {
        return {
            ok: false, code: 'INVALID_INPUT',
            message: `Each scope must be a non-empty string of at most ${MAX_SCOPE_LENGTH} characters`,
        };
    }
    const invalid = exceedsCeiling(config.maxAgentScopes, raw);
    if (invalid.length > 0) {
        return { ok: false, code: 'INVALID_INPUT', message: `Scopes exceed node maximum: ${invalid.join(', ')}`, exceeding: invalid };
    }
    return { ok: true, scopes: [...raw] };
}

/**
 * Why `wanted` cannot become the whole permission list of `agent`, or null when it can, from the two
 * rules every writer of a whole list asks: an agent an operator service made required keeps every
 * word its entry gave (services/operator-services-record/required.ts), and an agent an organisation's
 * identity provider connected gets no word its groups do not give (services/sso-record/scopes.ts).
 * PATCH /v1/agents/:name/scopes, the configure surfaces (at the proposal and at the write) ask it
 * here; POST /v1/agents/:name/allow and /read-through, which add words to the held list, ask the
 * organisation's rule on the words they add, and a device re-approval leaves such a word out of the
 * grant (routes/agents/device-auth-approve.ts). Configure asked only the first rule until 2026-12-16,
 * so it stored words the organisation withheld, which the runtime ceiling then never let into force
 * (security review portion 18, remark 6).
 */
export async function agentScopeListRefusal(
    deps: AgentWriteDeps,
    agent: Pick<AgentRecord, 'gaii' | 'managedBy' | 'managedGroups'> & Partial<Pick<AgentRecord, 'tags' | 'name'>>,
    wanted: readonly string[],
): Promise<AgentWriteRefusal | null> {
    // A connector's anchor keeps exactly its two words, whichever writer asks (./anchor.ts).
    const anchor = anchorScopeListRefusal({ tags: agent.tags, name: agent.name ?? agent.gaii }, wanted);
    if (anchor) return { ok: false, code: anchor.code, message: anchor.message };
    const required = await requiredScopeRefusal(deps.storage, deps.config, agent.gaii, [...wanted]);
    if (required) return { ok: false, code: required.code, message: required.message };
    const managed = await organisationManagedRefusal(deps.storage, deps.config, agent, wanted);
    if (managed) return { ok: false, code: managed.code, message: managed.message, details: { withheld: managed.withheld } };
    return null;
}

/** The fields a caller may set on an agent record through this file. Each one arrives unvalidated. */
export interface AgentProfileFields {
    displayName?: unknown;
    description?: unknown;
    mode?: unknown;
    tags?: unknown;
    defaultScopes?: unknown;
}

/**
 * Turn a caller's field bag into the exact record update, or refuse it.
 *
 * Separate from the write so a door that proposes a change before applying it can refuse bad input
 * and show the value it will actually store. Tags come back normalised, which is what makes the
 * proposal a proposal rather than a guess: `aimeat_operator_agent_configure` shows the owner a diff
 * and mints a token bound to it, and the token has to bind to the stored form.
 */
export function normaliseAgentProfile(
    config: AimeatConfig,
    fields: AgentProfileFields,
): { ok: true; updates: Partial<AgentRecord> } | AgentWriteRefusal {
    const updates: Partial<AgentRecord> = {};

    if (fields.displayName !== undefined) {
        if (typeof fields.displayName !== 'string' || fields.displayName.length > MAX_DISPLAY_NAME) {
            return {
                ok: false, code: 'INVALID_INPUT',
                message: `display name must be a string of at most ${MAX_DISPLAY_NAME} characters`,
            };
        }
        updates.displayName = fields.displayName;
    }

    if (fields.description !== undefined) {
        if (typeof fields.description !== 'string' || fields.description.length > MAX_DESCRIPTION) {
            return {
                ok: false, code: 'INVALID_INPUT',
                message: `description must be a string of at most ${MAX_DESCRIPTION} characters`,
            };
        }
        updates.description = fields.description;
    }

    if (fields.mode !== undefined) {
        const mode = normaliseMode(fields.mode);
        if (!mode.ok) return mode;
        updates.mode = mode.mode;
    }

    if (fields.tags !== undefined) {
        const tags = normaliseTags(fields.tags);
        if (!tags.ok) return tags;
        updates.tags = tags.tags;
    }

    if (fields.defaultScopes !== undefined) {
        const scopes = normaliseScopeList(config, fields.defaultScopes);
        if (!scopes.ok) return { ok: false, code: scopes.code, message: scopes.message };
        updates.defaultScopes = scopes.scopes;
    }

    return { ok: true, updates };
}

/**
 * Where the agent's HOST manages it, checked before it is stored.
 *
 * This value is rendered as a link the owner clicks, and it arrives from a principal rather than
 * from the node, so the scheme is the gate: `javascript:` and `data:` are links too, and a stored
 * one would run in the owner's own session the moment they clicked the agent card. http and https
 * are the whole vocabulary. Length is capped because nothing legitimate needs more and a URL column
 * is not a place to park text.
 *
 * Empty or null clears it, which is how a host that moved says so.
 */
function normaliseConsoleUrl(raw: unknown): { ok: true; consoleUrl: string | null } | AgentWriteRefusal {
    if (raw === null || raw === undefined || raw === '') return { ok: true, consoleUrl: null };
    if (typeof raw !== 'string') {
        return { ok: false, code: 'INVALID_INPUT', message: 'console_url must be a string, or null to clear it' };
    }
    const value = raw.trim();
    if (value.length > MAX_CONSOLE_URL) {
        return { ok: false, code: 'INVALID_INPUT', message: `console_url must be at most ${MAX_CONSOLE_URL} characters` };
    }
    let parsed: URL;
    try {
        parsed = new URL(value);
    } catch {
        // The exception IS the answer: an address that will not parse is not one.
        return { ok: false, code: 'INVALID_INPUT', message: 'console_url must be an absolute http(s) URL' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, code: 'INVALID_INPUT', message: 'console_url must be an absolute http(s) URL' };
    }
    return { ok: true, consoleUrl: value };
}

/**
 * Point a same-owner agent at the page where its HOST manages it.
 *
 * Same-owner rather than owner-only, matching tags and mode, and for the same reason those are: the
 * writer is usually not a person. An agent created by a sibling (a fleet concierge acting on a
 * task) is the case this exists for, and that sibling is the only party that knows the address.
 */
export async function setAgentConsoleUrl(
    deps: AgentWriteDeps,
    callerOwner: string,
    identifier: string,
    rawUrl: unknown,
): Promise<AgentWriteOutcome> {
    const target = await loadSameOwnerAgent(deps, callerOwner, identifier,
        'You can only set the console address of agents owned by the same owner');
    if (!target.ok) return target;

    const normalised = normaliseConsoleUrl(rawUrl);
    if (!normalised.ok) return normalised;

    const updated = await deps.storage.updateAgent(target.gaii, { consoleUrl: normalised.consoleUrl });
    if (!updated) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };
    emitChange('agents');
    return { ok: true, agent: updated };
}

/** Replace the tag list on a same-owner agent, normalised by the rules in normaliseTags(). */
export async function setAgentTags(
    deps: AgentWriteDeps,
    callerOwner: string,
    identifier: string,
    rawTags: unknown,
): Promise<AgentWriteOutcome> {
    const target = await loadSameOwnerAgent(deps, callerOwner, identifier,
        'You can only update tags for agents owned by the same owner');
    if (!target.ok) return target;

    const normalised = normaliseTags(rawTags);
    if (!normalised.ok) return normalised;
    // The anchor tag is given and taken only by making and deleting an anchor (./anchor.ts).
    const reserved = anchorTagRefusal(target.agent.tags, normalised.tags);
    if (reserved) return { ok: false, code: reserved.code, message: reserved.message };

    const updated = await deps.storage.updateAgent(target.gaii, { tags: normalised.tags });
    if (!updated) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };
    emitChange('agents');
    return { ok: true, agent: updated };
}

/**
 * Set several owner-managed fields of a same-owner agent in one write, with the same vocabulary the
 * single-field writers use and the same Hello Integration step-list re-derive a mode change owes.
 *
 * The caller decides whether the change is ALLOWED (the operator tool's narrow-only rule on scopes
 * is a privilege question, and it stays where the propose-then-confirm flow can answer it before a
 * token is minted); this decides whether the values are WELL FORMED and performs the write.
 */
export async function setAgentProfile(
    deps: AgentWriteDeps,
    callerOwner: string,
    identifier: string,
    fields: AgentProfileFields,
    /** The caller's identity, as setAgentMode takes it: an agent that changes a mode is shown to the owner. */
    callerSub?: string,
    /**
     * The caller's rule for a new scope list, asked on the list stored when the write lands (for an
     * agent caller, services/agent/scope-add.ts checkScopeAddition): null lets the list through, a
     * refusal stops the whole write. Without it any list passes, as before.
     */
    scopeRule?: (held: readonly string[]) => AgentWriteRefusal | null,
    /**
     * A confirmed proposal: the fields as the owner was shown them, and the clearance to write with the
     * others (its own rules are services/agent/clearance.ts's, asked before). Everything is one write,
     * made only while each shown field still holds that value; else CHANGED_SINCE_READ, nothing written.
     */
    against?: { shown: AgentProfileState; clearance?: string | null },
): Promise<AgentWriteOutcome> {
    const target = await loadSameOwnerAgent(deps, callerOwner, identifier,
        'You can only configure agents owned by the same owner');
    if (!target.ok) return target;

    const normalised = normaliseAgentProfile(deps.config, fields);
    if (!normalised.ok) return normalised;
    if (Object.keys(normalised.updates).length === 0 && against?.clearance === undefined) {
        return { ok: false, code: 'INVALID_INPUT', message: 'No fields to change' };
    }
    // A required operator service's agent: its mode stays, and its list keeps every word the entry gave.
    const modeChanged = !!normalised.updates.mode && normalised.updates.mode !== (target.agent.mode ?? 'interactive');
    if (modeChanged) {
        const fenced = await requiredAgentFence(deps, target.gaii, callerSub, 'changing its mode');
        if (fenced) return fenced;
    }
    // A required operator service's agent keeps its entry's words, and an agent an organisation manages
    // gets none its groups do not give (agentScopeListRefusal, the rules PATCH /v1/agents/:name/scopes asks).
    if (normalised.updates.defaultScopes) {
        const refused = await agentScopeListRefusal(deps, target.agent, normalised.updates.defaultScopes);
        if (refused) return refused;
    }
    // The anchor tag is given and taken only by making and deleting an anchor (./anchor.ts).
    if (normalised.updates.tags) {
        const reserved = anchorTagRefusal(target.agent.tags, normalised.updates.tags);
        if (reserved) return { ok: false, code: reserved.code, message: reserved.message };
    }

    // The scope list is written only over the list stored when the write lands (services/scope/list-swap.ts
    // changeScopeList), with the caller's rule asked on that list: a word the owner removed after the
    // caller's check read the agent counts as an addition again, and is never put back by a list built
    // before the removal (security review portion 18, coherence C4). The list goes first, so a refused
    // list leaves every other field as it was.
    const { defaultScopes: nextScopes, ...rest } = normalised.updates;
    if (against) {
        const refused = nextScopes && scopeRule ? scopeRule(target.agent.defaultScopes ?? []) : null;
        if (refused) return refused;
        const next = { ...normalised.updates as AgentProfileState, ...(against.clearance !== undefined ? { clearance: against.clearance } : {}) };
        if (!await deps.storage.updateAgentProfileIf(target.gaii, against.shown, next)) {
            return { ok: false, code: 'CHANGED_SINCE_READ', message: 'The agent changed after it was read. Nothing was changed.' };
        }
        if (nextScopes) await noteChangedByHand(deps.storage, target.gaii, target.agent.defaultScopes ?? [], nextScopes);
    } else if (nextScopes) {
        const refused: { by: AgentWriteRefusal | null } = { by: null };
        const written = await changeAgentScopesByHand(deps.storage, target.gaii, target.agent.defaultScopes ?? [], (held) => {
            refused.by = scopeRule ? scopeRule(held) : null;
            return refused.by ? null : [...nextScopes];
        });
        if (!written) return refused.by ?? { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };
    }
    const updated = Object.keys(rest).length > 0 && !against
        ? await deps.storage.updateAgent(target.gaii, rest)
        : await deps.storage.getAgent(target.gaii);
    if (!updated) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };

    // A mode change owes the step-list re-derive whether it arrived alone or alongside a rename.
    if (normalised.updates.mode) await syncOnboardingFlowToMode(deps.storage, target.gaii, normalised.updates.mode);
    // An agent changed a mode: the owner is told, as setAgentMode tells them (decision of 2026-10-27).
    if (modeChanged && callerSub?.includes('#')) {
        await noticeAgentModeChange(deps.storage, ownerGhiiOf(target.gaii), target.agent.name, normalised.updates.mode!,
            callerSub === target.gaii ? null : callerSub.split('#')[0]);
    }

    // A scope change makes every open MCP session's tool list wrong, because the scopes decided
    // which tools it registered. Said here rather than at the caller: this is the shared write, and
    // a notification that lives at one of two doors is the half-working kind.
    // …and the tool list is only the MCP half. A connector holds a token pinned on the node at
    // attach, so an open tunnel goes on being authorized by the old permissions until it is told.
    // The comment above is the reason this pairing exists: a notification at one of two doors is
    // the half-working kind, and this was at one of THREE.
    if (normalised.updates.defaultScopes) {
      emitToolListChanged(target.gaii);
      nodeContext().tunnel?.notifyScopesChanged(target.gaii);
    }

    emitChange('agents');
    return { ok: true, agent: updated };
}

/**
 * Set the operational mode of a same-owner agent, then bring its Hello Integration step list in
 * line with the mode's flow.
 *
 * The step-list sync fires whenever the stored step SET differs from what the mode asks for, so it
 * also repairs an agent already in the target mode with a stale set, and is a no-op otherwise.
 * Progress on steps that carry over (same id) is preserved. Best-effort: a sync failure must never
 * fail the mode change, which is the write the caller asked for.
 */
/**
 * How an agent is meant to be RUN, set by anyone acting for its owner.
 *
 * IT IS THE NODE'S SWITCH, NOT A DEFINITION'S. `agent-task-rules.ts` auto-activates a queued task
 * only for a `task-runner`, and a spawner's roster is `GET /v1/agents?run_mode=spawn` — both read
 * the node's record. A crew whose behaviour lives in Python has no definition here at all, and if
 * this rode on one it could never be spawned however it was written. It does not: the field is on
 * the agent, like `mode` and `maxConcurrentTasks`, and for the same reason.
 *
 * Recorded here and honoured by the runtime. The node never enforces it: it does not start the
 * process, and a server-side check about a process the server does not run is a second opinion.
 *
 * THREE STATES, AND EVERY ONE OF THEM REACHABLE FROM EVERY OTHER. `null` is not the absence of a
 * setting, it is a setting: nobody has said, so a spawner leaves the agent alone. That is exactly
 * why 302 agents were not backfilled to `spawn` — turning "nobody has said" into "start workers for
 * this" would be the node deciding on the owner's behalf. A value you can enter and not leave makes
 * that argument one-way: a mistaken `spawn` was permanent, and the roster would then carry an agent
 * nobody had ever meant to put there. `null` clears it, the same way it clears a runtime source in
 * the function below, and for the same reason: a claim nobody stands behind is worse than none.
 *
 * An absent field is NOT a clear. `{}` means "change nothing" and `{ run_mode: null }` means "take
 * it back to nobody has said" — a caller that forgot the key must not silently wipe the setting.
 */
/**
 * What this agent is, in a sentence, for whoever reads it.
 *
 * IT IS THE ONE FIELD ON THE A2A CARD A STRANGER ACTUALLY READS, and until 2026-09-03 it was
 * write-once: set at registration and editable by nobody, through any door. An agent whose job
 * changed described its old job for ever, and the card was technically perfect and told a stranger
 * the wrong thing.
 *
 * THE NAME IS NOT EDITABLE AND MUST NOT BECOME SO. It is a component of the GAII, so changing it
 * would change the identity every credential, task, memory key and pinned peer record is filed
 * under. The description carries no identity, which is exactly why it can move.
 *
 * Bounded at 2000 characters, and an empty string clears it — a description nobody has written is
 * better than one that is no longer true, and the card falls back to its own sentence about the
 * node when this is absent.
 */
export async function setAgentDescription(
    deps: AgentWriteDeps,
    callerOwner: string,
    identifier: string,
    raw: unknown,
): Promise<AgentWriteOutcome> {
    const target = await loadSameOwnerAgent(deps, callerOwner, identifier,
        'You can only change the description of agents owned by the same owner');
    if (!target.ok) return target;

    if (typeof raw !== 'string') {
        return { ok: false, code: 'INVALID_INPUT', message: 'description must be a string. Send an empty one to clear it.' };
    }
    const description = raw.trim().slice(0, 2000);
    const updated = await deps.storage.updateAgent(target.gaii, { description });
    if (!updated) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };
    emitChange('agents');
    return { ok: true, agent: updated };
}

export async function setAgentRunMode(
    deps: AgentWriteDeps,
    callerOwner: string,
    identifier: string,
    rawRunMode: unknown,
    callerPrincipal?: string,
): Promise<AgentWriteOutcome> {
    const target = await loadSameOwnerAgent(deps, callerOwner, identifier,
        'You can only set the run mode of agents owned by the same owner');
    if (!target.ok) return target;
    const fenced = await requiredAgentFence(deps, target.gaii, callerPrincipal, 'changing its run mode');
    if (fenced) return fenced;

    // `null` clears. `undefined` does not: it is a caller that sent no field, and wiping a setting
    // because a key was missing is the kind of write nobody can see coming.
    const clearing = rawRunMode === null;
    if (!clearing && rawRunMode !== 'spawn' && rawRunMode !== 'resident') {
        return { ok: false, code: 'INVALID_INPUT', message: "run_mode must be 'spawn', 'resident', or null to leave it unset" };
    }
    const updated = await deps.storage.updateAgent(target.gaii, { runMode: clearing ? null : rawRunMode });
    if (!updated) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };
    emitChange('agents');
    return { ok: true, agent: updated };
}

/**
 * What code backs an agent, as its runtime describes it.
 *
 * DECLARED, NEVER CHECKED. Every field but one is the runtime's word about a disk this node cannot
 * read; `reportedAt` is the node's clock, and it is what turns "what was it running" into a
 * question with an answer rather than a guess. Strings are trimmed and bounded because a report
 * from a runtime is untrusted input like any other.
 *
 * `null` clears it — a runtime that stops being the thing that runs this agent should be able to
 * say so, and a stale claim is worse than none.
 */
export async function setAgentRuntimeSource(
    deps: AgentWriteDeps,
    callerOwner: string,
    identifier: string,
    raw: unknown,
    callerPrincipal?: string,
): Promise<AgentWriteOutcome> {
    const target = await loadSameOwnerAgent(deps, callerOwner, identifier,
        'You can only report the runtime of agents owned by the same owner');
    if (!target.ok) return target;
    // Clearing a local-model mark hides records labelled against outside AI, as a lowered clearance does:
    // for a required operator service's agent only its own runtime reports it (S10).
    const fenced = await requiredAgentFence(deps, target.gaii, callerPrincipal, 'changing what it reports it runs on');
    if (fenced) return fenced;

    if (raw === null) {
        const cleared = await deps.storage.updateAgent(target.gaii, { runtimeSource: null });
        if (!cleared) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };
        emitChange('agents');
        return { ok: true, agent: cleared };
    }
    const src = raw as Record<string, unknown>;
    if (!src || typeof src !== 'object' || Array.isArray(src) || typeof src.kind !== 'string' || !src.kind.trim()) {
        return { ok: false, code: 'INVALID_INPUT',
            message: 'runtime_source needs a `kind` (e.g. "python" or "crew-def"), or null to clear it' };
    }
    const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
    if (src.llm !== undefined && src.llm !== 'node' && src.llm !== 'machine' && src.llm !== 'local') {
        return { ok: false, code: 'INVALID_INPUT',
            message: "runtime_source.llm is 'node' (the crew's model calls go through this node's /v1/llm), 'machine' (the crew calls its provider with a key on its own machine) or 'local' (the model runs on the crew's own machine and no prompt leaves it)" };
    }
    const stored = {
        kind: src.kind.trim().slice(0, 64),
        ...(str(src.file, 512) ? { file: str(src.file, 512) } : {}),
        ...(str(src.sha256, 128) ? { sha256: str(src.sha256, 128) } : {}),
        ...(str(src.commit, 128) ? { commit: str(src.commit, 128) } : {}),
        ...(str(src.runtime, 128) ? { runtime: str(src.runtime, 128) } : {}),
        ...(Number.isInteger(src.definition_revision) ? { definitionRevision: src.definition_revision as number } : {}),
        ...(src.llm === 'node' || src.llm === 'machine' || src.llm === 'local' ? { llm: src.llm as 'node' | 'machine' | 'local' } : {}),
        reportedAt: new Date().toISOString(),
    };
    const updated = await deps.storage.updateAgent(target.gaii, { runtimeSource: stored });
    if (!updated) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };
    emitChange('agents');
    return { ok: true, agent: updated };
}

/**
 * `callerSub` is the principal that asked (`req.auth.sub`, or the MCP session's agent). When it is an
 * agent and the mode changed, the owner gets a notice naming the agent that changed it.
 */
export async function setAgentMode(
    deps: AgentWriteDeps,
    callerOwner: string,
    identifier: string,
    rawMode: unknown,
    callerSub?: string,
): Promise<AgentWriteOutcome> {
    const target = await loadSameOwnerAgent(deps, callerOwner, identifier,
        'You can only update the mode of agents owned by the same owner');
    if (!target.ok) return target;
    const fenced = await requiredAgentFence(deps, target.gaii, callerSub, 'changing its mode');
    if (fenced) return fenced;

    const checked = normaliseMode(rawMode);
    if (!checked.ok) return checked;
    const mode = checked.mode;

    const updated = await deps.storage.updateAgent(target.gaii, { mode });
    if (!updated) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${identifier}` };

    await syncOnboardingFlowToMode(deps.storage, target.gaii, mode);
    if (callerSub?.includes('#') && (target.agent.mode ?? 'interactive') !== mode) {
        await noticeAgentModeChange(deps.storage, ownerGhiiOf(target.gaii), target.agent.name, mode, callerSub === target.gaii ? null : callerSub.split('#')[0]);
    }

    emitChange('agents');
    return { ok: true, agent: updated };
}

/**
 * Tell the owner that an agent changed an agent's mode. The mode decides what the agent may do for
 * the owner: an agent in the workstation mode answers the steps of the owner's goals that wait for
 * the owner, so a change the owner did not make in person is shown to them (secaudit2026oct26,
 * goals:person-step-answer-via-self-set-workstation-mode; developer decision 2026-10-27: allowed,
 * and made visible). `by` is the sibling agent's name, or null when the agent changed its own mode.
 */
async function noticeAgentModeChange(storage: Storage, ownerGhii: string, agent: string, mode: string, by: string | null): Promise<void> {
    const self = by === null;
    await notify(storage, ownerGhii, {
        type: self ? 'agent_mode_self_set' : 'agent_mode_set_by_agent',
        title: self ? `Your agent ${agent} changed its own mode` : `Your agent ${by} changed the mode of ${agent}`,
        body: `The mode of ${agent} is now "${mode}". In the "workstation" mode an agent may answer for you the steps of your goals that wait for you. You can change the mode on the agent's page.`,
        // The agent's own card, where the body says the mode is changed.
        link: `/v1/profile?tab=agents&agent=${encodeURIComponent(agent)}`,
        i18n: { key: self ? 'agent_mode_self_set' : 'agent_mode_set_by_agent', vars: { agent, mode, ...(self ? {} : { by }) } },
    }).catch((err: unknown) => logger.warn('agent mode: the owner could not be told about a mode change', { agent, error: String(err) }));
}

/**
 * Re-derive the Hello Integration step list for `mode` and write it back when the step set changed.
 * A device-authed agent registers as 'interactive' (the connector no longer passes --mode) and
 * self-sets 'task-runner' at startup; without this it would keep showing the full flow, 7/16 where
 * 7/7 is the truth.
 */
async function syncOnboardingFlowToMode(storage: Storage, gaii: string, mode: AgentRecord['mode']): Promise<void> {
    try {
        const onboarding = await storage.getOnboarding(gaii);
        if (!onboarding) return;
        const steps = deriveStepsForMode(onboarding.steps, mode);
        if (!steps) return;

        const allRequiredPassed = steps.filter(s => s.required).every(s => s.status === 'passed');
        await storage.updateOnboarding(gaii, {
            steps,
            status: allRequiredPassed ? 'completed' : 'in_progress',
            ...(allRequiredPassed && !onboarding.completedAt ? { completedAt: new Date().toISOString() } : {}),
        });
    } catch (err) {
        logger.error('mode change: could not re-derive onboarding steps', { gaii, error: String(err) });
    }
}

/**
 * Store an agent's capability self-report.
 *
 * `liveMcpSession` marks the caller as speaking over an authenticated agent session. An mcp-type
 * capability is verified only when it also names a server the node knows (feature-list audit 74). Languages are their own
 * field, never folded into the domain list.
 */
export async function setAgentCapabilities(
    deps: AgentWriteDeps,
    agentGaii: string,
    input: unknown,
    opts: { liveMcpSession: boolean },
): Promise<AgentWriteOutcome> {
    const agent = await deps.storage.getAgent(agentGaii);
    if (!agent) return { ok: false, code: 'AGENT_NOT_FOUND', message: `Agent not found: ${agentGaii}` };

    const parsed = AgentCapabilitiesUpdateSchema.safeParse(input);
    if (!parsed.success) {
        return {
            ok: false,
            code: 'INVALID_INPUT',
            message: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '),
        };
    }
    const body = parsed.data;

    // Verified means the node checked it. An mcp-type capability is verified when the agent reports it
    // over its own session AND it names a server the node knows: one the owner attached or may use
    // (services/mcp-client/registry.ts). A server on the agent's own computer cannot be checked from
    // here, so it is reported, not verified; the name alone made it verified (feature-list audit 74).
    const ownerGhii = ownerGhiiOf(agentGaii);
    const technicalCapabilities: AgentTechnicalCapability[] = await Promise.all(body.technical.map(async cap => ({
        name: cap.name,
        type: cap.type,
        verified: opts.liveMcpSession && cap.type === 'mcp'
            && !!(await requireUsableServer(deps.storage, ownerGhii, cap.name, deps.config)),
    })));

    const updated = await deps.storage.updateAgent(agentGaii, {
        technicalCapabilities,
        domainCapabilities: [...body.domain],
        ...(body.languages !== undefined && { languages: body.languages }),
        ...(body.modules_loaded !== undefined && { modulesLoaded: body.modules_loaded }),
        ...(body.limitations !== undefined && { agentLimitations: body.limitations }),
    });
    if (!updated) return { ok: false, code: 'UPDATE_FAILED', message: 'Failed to update capabilities' };

    emitChange('agent-capabilities');
    return { ok: true, agent: updated };
}

/**
 * Stamp the platform (and model) an agent reported about itself during the identify_platform step,
 * and put the agent in the mode that platform implies.
 *
 * Attribution first: platform and model are self-reported, and a platform delegates to subagents on
 * other models mid-session, so neither is evidence of what ran.
 *
 * The mode part is what stops an agent stranding itself. A Claude Desktop / VS Code agent registers
 * in the default 'interactive' mode and therefore gets the full 13-step Hello Integration, which
 * includes `configure_delivery` — a step that wants a webhook or a watchdog seen within ten minutes.
 * A conversation-triggered agent has neither and never will, so its checklist can never complete: it
 * sits at 9/12 forever while being, in fact, fully connected. That is a real production case (an
 * external user, August 2026), and the agent's own attempt to fix it made it worse, because it
 * guessed at the mode vocabulary ("MCP") instead of the value the node accepts.
 *
 * The node already knows better than the agent does: `identify_platform` is step two, and the
 * platform string says whether the agent is node-resident. So the inference happens here, before the
 * checklist has anything to strand on.
 *
 * Only an UNCHOSEN mode is overwritten ('interactive' is the registration default, and undefined is
 * an older record). A mode someone deliberately set — task-runner, autonomous, coordinator — is left
 * exactly as it is, and so is an agent already in workstation mode.
 *
 * This writes the AGENT RECORD only and returns the mode it moved the agent to. The step list is the
 * caller's, deliberately: it is confirming a step against an onboarding record it already holds in
 * memory, and a second writer re-deriving that list underneath would be overwritten by the caller's
 * own persist a moment later. The caller re-derives with `deriveStepsForMode` and persists once.
 */
export async function recordSelfReportedPlatform(
    storage: Storage,
    agentGaii: string,
    body: Record<string, unknown>,
): Promise<{ modeSetTo?: NonNullable<AgentRecord['mode']> }> {
    const model = typeof body.model === 'string' && body.model.trim()
        ? body.model.trim().toLowerCase().slice(0, 64) : undefined;
    const platform = body.platform as string;

    const current = await storage.getAgent(agentGaii);
    const inferred = inferModeFromPlatform(platform);
    const modeIsUnchosen = !current?.mode || current.mode === 'interactive';
    const modeSetTo = inferred && inferred !== current?.mode && modeIsUnchosen ? inferred : undefined;

    // A report with no version keeps the stored one for the same platform and clears it for another,
    // whose version it would otherwise be read as.
    const unversioned = platform === current?.platform ? undefined : null;
    await storage.updateAgent(agentGaii, {
        platform,
        platformVersion: typeof body.platform_version === 'string' ? body.platform_version : unversioned,
        platformDetectedBy: 'self_report',
        ...(model ? { model, modelDetectedBy: 'self_report' as const } : {}),
        ...(modeSetTo ? { mode: modeSetTo } : {}),
    });
    // The agent's own report moved it to the mode that answers the owner's goal steps: the owner is
    // told, as when the agent sets that mode itself (secaudit2026oct26).
    if (modeSetTo === 'workstation' && current) {
        await noticeAgentModeChange(storage, ownerGhiiOf(agentGaii), current.name, modeSetTo, null);
    }

    return { modeSetTo };
}
