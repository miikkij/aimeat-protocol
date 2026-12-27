/**
 * @file src/services/record/write-target.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "Write this into the OWNER's namespace, not mine" — the one place that decides
 *   whether an agent's write is redirected, so POST and PUT cannot drift apart.
 *
 *   Memory is keyed by whoever wrote it: an agent token writes under its own GAII, and no scope
 *   changed that, because scopes decide whether a call is ALLOWED, never where it LANDS. This is the
 *   single deliberate exception, and it is built to the shape the product already uses for the same
 *   idea elsewhere — `messages:send-as-owner`, which lets an agent reply as the human.
 *
 *   Two conditions, both required, neither sufficient:
 *
 *   1. **The caller asks for it**, per request (`owner_scope: true`). Without this every existing
 *      agent keeps writing exactly where it always did. A scope that silently redirected writes
 *      would move an agent's own records out from under its own reads — a data migration disguised
 *      as a permission.
 *   2. **The owner granted `memory:write-as-owner`** on that agent. Granular agents opt in; a `*`
 *      agent already has it, matching how `messages:send-as-owner` is bundled
 *      (src/tool-catalog/scopes.ts).
 *
 *   What this does NOT touch: `visibility`. Where a record lands and who may read it are different
 *   axes. A record written into the owner's namespace with `visibility:'public'` is exactly as
 *   public as it was before.
 * @structure resolveWriteTarget(req, config, ownerScopeRequested) → { gaii, delegatedOwnerWrite, reservedAllowed } | denial ·
 *   resolveMcpWriteTarget(args) → { gaii } | denial · namedAgentTarget(storage, auth, own, agent) → { gaii } | denial ·
 *   hasWriteAsOwner · hasWriteReserved
 * @usage
 *   const t = resolveWriteTarget(req, config, body.owner_scope === true);
 *   if ('deny' in t) { res.status(403).json(error(...t.deny)); return; }
 * @version-history
 *   2026-12-27 — The refusal of a package's record list names the package tools (security review portion 73).
 *   v1.5.0 — 2026-12-22 — namedAgentTarget: the rule for POST /v1/memory's `agent`, moved here from
 *     routes/memory/crud.ts, so `?agent=` on /v1/memory/:key asks the same one.
 *   v1.4.1 — 2026-12-15 — resolveWriteTarget and resolveMcpWriteTarget ask one ownerScopeOutcome, which
 *     the two copies had written twice and once let drift (portion 15 coherence remark 18). Each still
 *     renders its own refusal; no change in behaviour.
 *   v1.4.0 — 2026-12-14 — resolveMcpWriteTarget: the person's own session asking owner_scope writes
 *     their memory, as resolveWriteTarget does; it answered SCOPE_DENIED or NO_OWNER.
 *   v1.3.0 — 2026-12-13 — A refused write with owner_scope hands an agent the address where its person
 *     allows memory:write-as-owner with one press, in place of the settings path; resolveMcpWriteTarget
 *     takes the node's baseUrl (wish-yhden-painalluksen-lupalinkki-oikeuksille-provenance-write-j).
 *   v1.2.1 — 2026-12-03 — Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   v1.2.0 — 2026-11-09 — resolveWriteTarget takes the fields it reads (WriteTargetAuth), so an MCP
 *     session's caller auth reaches the same decision as a verified token (services/memory-patch).
 *   v1.1.0 — 2026-11-04 — Moved unchanged from routes/memory/owner-target.ts, so the MCP tools and the
 *     routes import the decision from a service. resolveWriteTarget takes anything that carries the
 *     verified token as `auth` (an Express request does), instead of the Express Request type
 *     (codebase analysis 2026-11-03, item D-f).
 *   v1.0.2 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts;
 *     secaudit 2026-10, C4).
 *   v1.0.1 — 2026-10-05 — hasWriteAsOwner is scopeIsCovered (secaudit 2026-10, C3).
 *   v1.0.0 — 2026-08-08 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { VerifiedToken } from '../../auth/jwt.js';
import type { Storage } from '../../storage/interface.js';
import { resolveIdentity, isOwnerInPerson, parseGAII, isValidGHII } from '../../utils/gaii.js';
import { appMayWriteKey, isPackageListKey, reservedKeyRefusalText } from '../../utils/reserved-keys.js';
import { serviceAsk } from '../permission-ask.js';

/**
 * The two scopes this module gates on. They are defined in utils/scope-coverage.ts — the one place
 * that knows `memory:write-reserved` is **deliberately NOT satisfied by `*`**, unlike every other
 * scope here. `*` is the one-click "Full access" template, and somebody choosing it is deciding
 * "this agent may act for me", not "this agent may point my decrypted AI key at a URL of its
 * choosing". The consequence of getting that wrong is credential exfiltration, so it costs one more
 * explicit tick in the detailed editor.
 *
 * Do not "fix" it into the wildcard family, and do not hand-roll a `*` test in a new surface that
 * grants or approves scopes — ask utils/scope-coverage.ts. Two surfaces hand-rolled it and both
 * became a way for an agent to grant itself this scope with no owner involved.
 */
export { WRITE_AS_OWNER_SCOPE, WRITE_RESERVED_SCOPE } from '../../utils/scope-coverage.js';
import { WRITE_AS_OWNER_SCOPE, WRITE_RESERVED_SCOPE, scopeIsCovered } from '../../utils/scope-coverage.js';

/** What resolveWriteTarget reads of a credential: a verified token has it, and so has a session caller's `auth`. */
export type WriteTargetAuth = Pick<VerifiedToken, 'sub' | 'owner' | 'roles' | 'scopes'> & { federated?: boolean; homeNode?: string };

export interface WriteTarget {
    /** The namespace the record will be written under. */
    gaii: string;
    /**
     * True only when a NON-owner principal was redirected into the owner's namespace. The
     * reserved-key guard keys off this, and it must stay false for an owner session: the account
     * holder writing their own keys is not a delegation.
     */
    delegatedOwnerWrite: boolean;
    /** True when this caller may also write the reserved, server-trusted owner keys. */
    reservedAllowed: boolean;
}

export interface WriteTargetDenied {
    /** `allow_url`: for an agent refused memory:write-as-owner, where its person allows it with one press. */
    deny: { code: string; message: string; allow_url?: string };
}

/**
 * Whether these scopes carry `memory:write-as-owner`, using the same rules as requireScope: the
 * global wildcard, the domain wildcard, or the exact string.
 */
export function hasWriteAsOwner(scopes: string[] | undefined): boolean {
    return scopeIsCovered(scopes ?? [], WRITE_AS_OWNER_SCOPE);
}

/**
 * Whether these scopes carry the reserved-key grant. EXACT STRING ONLY — see WRITE_RESERVED_SCOPE.
 */
export function hasWriteReserved(scopes: string[] | undefined): boolean {
    return (scopes ?? []).includes(WRITE_RESERVED_SCOPE);
}

/**
 * The owner_scope decision both surfaces render (resolveWriteTarget, resolveMcpWriteTarget): the
 * caller's own namespace when it did not ask; its own when it is the person in person, for whom the flag
 * adds nothing; a refusal for want of memory:write-as-owner; else the owner's namespace.
 */
function ownerScopeOutcome(requested: boolean, inPerson: boolean, scopes: string[] | undefined): 'own' | 'in-person' | 'needs-word' | 'owner' {
    if (!requested) return 'own';
    if (inPerson) return 'in-person';
    return hasWriteAsOwner(scopes) ? 'owner' : 'needs-word';
}

/**
 * Decide where a memory write lands.
 *
 * Returns the caller's own namespace unless they explicitly asked to write as the owner AND hold the
 * scope. An owner session is already the owner, so the request is a no-op for it rather than an
 * error — asking for what you are is not a mistake worth a 403.
 */
export function resolveWriteTarget(
    req: { auth?: WriteTargetAuth }, config: AimeatConfig, ownerScopeRequested: boolean,
): WriteTarget | WriteTargetDenied {
    const own = resolveIdentity(req.auth!, config.nodeId);
    const roles = req.auth!.roles ?? [];

    // An ecosystem app writes into its own `eco:` namespace and never the owner's. That boundary is
    // stated in utils/gaii.ts and this flag must not become the way around it. (An ecosystem session
    // is never the person in person, so asking this first decides what asking it after did.)
    if (ownerScopeRequested && roles.includes('ecosystem')) {
        return { deny: {
            code: 'FORBIDDEN',
            message: 'An ecosystem app writes into its own namespace. Owner-area access is granted through data areas, not this flag.',
        } };
    }

    const outcome = ownerScopeOutcome(ownerScopeRequested, isOwnerInPerson(req.auth), req.auth!.scopes);
    if (outcome === 'own') return { gaii: own, delegatedOwnerWrite: false, reservedAllowed: false };
    // An owner session already writes to the owner namespace; the flag adds nothing.
    if (outcome === 'in-person') return { gaii: own, delegatedOwnerWrite: false, reservedAllowed: true };

    if (outcome === 'needs-word') {
        // An agent hands its person the address where they allow it with one press (services/permission-ask.ts).
        const ask = serviceAsk(own, [WRITE_AS_OWNER_SCOPE], config.baseUrl);
        return { deny: {
            code: 'SCOPE_DENIED',
            message: `Scope "${WRITE_AS_OWNER_SCOPE}" required to write into the owner's namespace. `
                + (ask ? ask.text : 'Your owner grants it per agent in Settings & Controls > Agents > the agent > permissions.'),
            ...(ask ? { allow_url: ask.allow_url } : {}),
        } };
    }

    return {
        gaii: `${req.auth!.owner}@${config.nodeId}`,
        delegatedOwnerWrite: true,
        reservedAllowed: hasWriteReserved(req.auth!.scopes),
    };
}

/**
 * May this caller name `agent` as the holder of the record it writes, deletes or puts back? The caller's
 * own identity is itself. Any other: the owner in person, for an agent of their own. An agent, an app and
 * a visitor from another node name nobody else. The one rule for POST /v1/memory's `agent` and for
 * `?agent=` on /v1/memory/:key; the caller of this function renders the refusal in its own words.
 */
export async function namedAgentTarget(
    storage: Pick<Storage, 'getAgent'>, auth: WriteTargetAuth, own: string, agent: string,
): Promise<{ gaii: string } | { deny: 'not-in-person' | 'not-own-agent' }> {
    if (agent === own) return { gaii: own };
    if (!isOwnerInPerson(auth)) return { deny: 'not-in-person' };
    const target = await storage.getAgent(agent);
    return target && target.owner === auth.owner ? { gaii: agent } : { deny: 'not-own-agent' };
}

/**
 * The same decision for the MCP write tool, so the two surfaces cannot drift apart.
 *
 * Returns the namespace to write under, or a denial the tool renders as an error. The denials name
 * the tick the owner has to make, because "SCOPE_DENIED" alone sends an agent looking for a
 * platform limitation that does not exist.
 */
export function resolveMcpWriteTarget(args: {
    agentGaii: string; ownerName: string | null; nodeId: string; baseUrl: string;
    scopes: string[]; key: string; ownerScope: boolean;
}): { gaii: string } | { deny: { error: string; message: string; how_to_fix: string; allow_url?: string; your_scopes?: string[] } } {
    // The person's own session already writes their memory, so the flag adds nothing, as on the REST
    // surface (resolveWriteTarget above). The handbook tells every chat to pass it for the person's
    // memory, and it answered a person SCOPE_DENIED or NO_OWNER.
    const outcome = ownerScopeOutcome(args.ownerScope, !parseGAII(args.agentGaii) && isValidGHII(args.agentGaii), args.scopes);
    if (outcome === 'own' || outcome === 'in-person') return { gaii: args.agentGaii };

    if (outcome === 'needs-word') {
        // The address where the person allows it with one press, and the sentence to hand them
        // (services/permission-ask.ts); the settings path only when the caller is not an agent.
        const ask = serviceAsk(args.agentGaii, [WRITE_AS_OWNER_SCOPE], args.baseUrl);
        return { deny: {
            error: 'SCOPE_DENIED',
            message: `Scope "${WRITE_AS_OWNER_SCOPE}" is required to write into the owner's namespace.`,
            your_scopes: args.scopes,
            how_to_fix: ask ? ask.text : 'The owner grants it in Settings & Controls > Agents > this agent > permissions > Memory.',
            ...(ask ? { allow_url: ask.allow_url } : {}),
        } };
    }
    if (!args.ownerName) {
        return { deny: {
            error: 'NO_OWNER',
            message: 'Cannot resolve your owner from this session.',
            how_to_fix: 'Reconnect the agent so the session has its owner.',
        } };
    }
    // The same reserved-key guard the app-grant path has: this write lands where the server reads
    // openrouter.* / ai-usage.* / profile.* and trusts what it finds.
    if (!appMayWriteKey(['agent'], args.key, true, hasWriteReserved(args.scopes))) {
        if (isPackageListKey(args.key)) {
            return { deny: {
                error: 'RESERVED_KEY', message: reservedKeyRefusalText(args.key),
                how_to_fix: 'Install, update or remove the package with its own tools: they need no permission for reserved keys.',
            } };
        }
        return { deny: {
            error: 'RESERVED_KEY',
            message: `"${args.key}" is one of the keys the server itself trusts (the AI-provider URL, the spend cap, the public profile). Writing it on the owner's behalf needs the separate "${WRITE_RESERVED_SCOPE}" grant, which is not part of full access.`,
            how_to_fix: 'The owner ticks it in Settings & Controls > Agents > this agent > permissions > Memory.',
        } };
    }
    return { gaii: `${args.ownerName}@${args.nodeId}` };
}
