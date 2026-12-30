/**
 * @file src/services/agent/identities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent's identities in other systems (AgentRecord.identities): the list, the
 *   merge of what the agent or its owner reports, the removal of one, and the node's check.
 *   GET/PUT/DELETE /v1/agents/:name/identities, POST /v1/agents/:name/identities/verify, the MCP
 *   tool aimeat_agent_identities and the identify_platform onboarding step all call this.
 *
 *   RULES (decision-agentin-tunnukset-ja-hello-integraation-kyvykkyyskoe-viisi-l):
 *   - `system` is a free word, so a new system needs no code.
 *   - Another identity NEVER grants a right. Nothing in the node reads this list for an
 *     authorization decision; rights stay on the agent's own GAII.
 *   - A caller never sets the status. What the agent reports is `claimed`, what the owner adds is
 *     `added_by_owner`, and only the node's own check makes an entry `verified`.
 *   - The first check method is "key on web" (`key_on_web`): the node fetches a document over
 *     HTTPS (through safeFetch) and passes when the document holds the agent's own Ed25519 public
 *     key as a JWK. The other methods (oidc, certificate, chain) are named and not built yet.
 *   - A passed check stores the host the document came from (`verifiedHost`, after any redirect) and
 *     says "Checked at <host>": the check proves the key is published there, and the url is the
 *     agent's or owner's to name, so the host is shown beside the id rather than tied to it (decision
 *     of 2026-12-16; tying the id to the host would refuse a key published elsewhere, such as a gist).
 *   - ONE WRITER AT A TIME. Every write reads the list and writes it whole, so report, remove and the
 *     end of a check queue per agent (withKeyLock), and a check reads the list again after its fetch
 *     and changes only its own entry: a removal made while a slow server answered stays removed.
 * @structure listIdentities · reportIdentities · removeIdentityFor · removeIdentity · verifyIdentity · plannedMethodFor ·
 *   holdsEd25519Key · agentKeyAsBase64Url · checkedAtSentence · IdentityDeps · IdentityOutcome · VerifyOutcome
 * @usage const out = await reportIdentities({ storage }, gaii, body.identities, 'agent');
 * @version-history
 *   2026-12-30 — Reads a long run of spaces or marks in one pass (utils/trim-end.ts; security review portion 98).
 *   2026-12-25 — removeIdentityFor: the agent itself and another agent of the owner holding agent:write
 *     remove an entry too (security review, item E1.1).
 *   2026-12-16 — A passed check stores `verifiedHost`, the host the document came from, and the answer
 *     says "Checked at <host>" (`message`; Lifecycle Central decision
 *     decision-an-agent-identity-check-shows-the-host-it-was-checked-at, F-29e66c5251, security review
 *     portion 20). The rule of the check is unchanged.
 *   v1.0.0 — 2026-12-13 — Initial (decision-agentin-tunnukset-ja-hello-integraation-kyvykkyyskoe-viisi-l).
 */
import type { Storage } from '../../storage/interface.js';
import type { AgentIdentity, AgentRecord } from '../../storage/types/identity.js';
import { emitChange } from '../event-bus.js';
import { defaultFetchJson, didWebUrl, type FetchJson } from '../dataspace/did-resolve.js';
import { AGENT_IDENTITIES_MAX, AgentIdentityListSchema, isHttpsUrl, type AgentIdentityInput } from '../../models/agent-identity-schemas.js';
import { withKeyLock } from '../signals/signal-service.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { agentGaiiFromIdentifier, mayActOnAgent, parseGAII } from '../../utils/gaii.js';
import type { OwnerActRefusal } from '../permission/acts-for-owner.js';
import { siblingActRefusal } from './sibling-act.js';
import { recordAgentAct } from '../agent-record/act-feed.js';
import { trimEndOf } from '../../utils/trim-end.js';

export interface IdentityDeps {
    storage: Storage;
    /** The JSON fetch the check uses; defaults to safeFetch with a 256 kB cap (did-resolve.ts). */
    fetchJson?: FetchJson;
}

export type IdentityFailureCode = 'AGENT_NOT_FOUND' | 'NOT_FOUND' | 'INVALID_INPUT' | 'METHOD_NOT_AVAILABLE' | 'UPDATE_FAILED' | 'CONFLICT';

export type IdentityOutcome =
    | { ok: true; identities: AgentIdentity[] }
    | { ok: false; code: IdentityFailureCode; message: string };

export type VerifyOutcome =
    /** `message`: "Checked at <host>: …" when the check passed, or why it did not. */
    | { ok: true; verified: boolean; identity: AgentIdentity; identities: AgentIdentity[]; message: string }
    | { ok: false; code: IdentityFailureCode; message: string; plannedMethod?: AgentIdentity['method'] | null };

const STATUS_RANK: Record<AgentIdentity['status'], number> = { claimed: 0, added_by_owner: 1, verified: 2 };

const sameEntry = (a: { system: string; id: string }, system: string, id: string): boolean =>
    a.system === system && a.id === id;

/** One writer of an agent's identity list at a time, within this process. */
const lockKey = (agentGaii: string): string => `agent-identities:${agentGaii}`;

async function loadAgent(deps: IdentityDeps, agentGaii: string): Promise<AgentRecord | null> {
    return deps.storage.getAgent(agentGaii);
}

async function writeIdentities(deps: IdentityDeps, agentGaii: string, identities: AgentIdentity[]): Promise<IdentityOutcome> {
    const updated = await deps.storage.updateAgent(agentGaii, { identities });
    if (!updated) return { ok: false, code: 'UPDATE_FAILED', message: 'Failed to update the agent\'s identities' };
    // The owner's Agents page reads the agent list; one live event refreshes it.
    emitChange('agents');
    return { ok: true, identities: updated.identities ?? identities };
}

/** The agent's identities as stored. */
export async function listIdentities(deps: IdentityDeps, agentGaii: string): Promise<IdentityOutcome> {
    const agent = await loadAgent(deps, agentGaii);
    if (!agent) return { ok: false, code: 'AGENT_NOT_FOUND', message: 'Agent not found' };
    return { ok: true, identities: agent.identities ?? [] };
}

/**
 * Merge reported identities into the agent's list, keyed by (system, id). Entries not named stay.
 *
 * The status is the node's: an agent's report is `claimed` and an owner's addition `added_by_owner`.
 * An entry that is already stronger keeps its status while its url is unchanged (a verified entry
 * stays verified, an owner's addition is not lowered by the agent repeating it). A changed url makes
 * the earlier check worthless, so the entry drops to the caller's status and its check is cleared.
 */
export async function reportIdentities(
    deps: IdentityDeps,
    agentGaii: string,
    items: unknown,
    by: 'agent' | 'owner',
): Promise<IdentityOutcome> {
    // Refuse before reading or writing anything: the input is checked whole.
    const parsed = AgentIdentityListSchema.safeParse(items);
    if (!parsed.success) {
        const first = parsed.error.issues[0];
        const where = first?.path.length ? ` (${first.path.join('.')})` : '';
        return { ok: false, code: 'INVALID_INPUT', message: `${first?.message ?? 'Invalid identities'}${where}` };
    }
    return withKeyLock(lockKey(agentGaii), () => mergeIdentities(deps, agentGaii, parsed.data, by));
}

async function mergeIdentities(
    deps: IdentityDeps, agentGaii: string, items: AgentIdentityInput[], by: 'agent' | 'owner',
): Promise<IdentityOutcome> {
    const agent = await loadAgent(deps, agentGaii);
    if (!agent) return { ok: false, code: 'AGENT_NOT_FOUND', message: 'Agent not found' };

    const now = new Date().toISOString();
    const byStatus: AgentIdentity['status'] = by === 'owner' ? 'added_by_owner' : 'claimed';
    const merged: AgentIdentity[] = [...(agent.identities ?? [])];
    for (const item of items) {
        const at = merged.findIndex(e => sameEntry(e, item.system, item.id));
        const prev = at >= 0 ? merged[at] : undefined;
        const issuer = item.issuer || undefined;
        const url = item.url || undefined;
        let next: AgentIdentity;
        if (prev && (prev.url ?? '') === (url ?? '')) {
            const status = STATUS_RANK[prev.status] >= STATUS_RANK[byStatus] ? prev.status : byStatus;
            next = { ...prev, ...(issuer !== undefined ? { issuer } : {}), status };
        } else {
            next = {
                system: item.system, id: item.id,
                ...(issuer !== undefined ? { issuer } : {}),
                ...(url !== undefined ? { url } : {}),
                status: byStatus,
                addedAt: prev?.addedAt ?? now,
            };
        }
        if (at >= 0) merged[at] = next; else merged.push(next);
    }
    if (merged.length > AGENT_IDENTITIES_MAX) {
        return { ok: false, code: 'INVALID_INPUT', message: `An agent has at most ${AGENT_IDENTITIES_MAX} identities; this would make ${merged.length}. Remove one first.` };
    }
    return writeIdentities(deps, agentGaii, merged);
}

/**
 * Remove one identity of the agent `identifier` names, for this caller: the owner in person, the agent
 * itself, or another agent of the owner holding agent:write. An entry gives no right, so taking one
 * away widens nothing (Jouni, 2026-12-25; removing was the owner's alone before).
 */
export async function removeIdentityFor(
    deps: IdentityDeps & { config: AimeatConfig }, caller: CallerContext, identifier: string, ref: { system: string; id: string },
): Promise<IdentityOutcome | OwnerActRefusal> {
    const agentGaii = agentGaiiFromIdentifier(identifier, caller.owner, deps.config.nodeId);
    const itself = mayActOnAgent(caller.auth, agentGaii, deps.config.nodeId);
    if (!itself) {
        const refused = await siblingActRefusal(deps, caller, agentGaii, ['agent:write'], {
            what: 'Removing an identity of another agent', own: 'This identity cannot be removed with this sign-in.',
        });
        if (refused) return refused;
    }
    const out = await removeIdentity(deps, agentGaii, ref.system, ref.id);
    if (out.ok) {
        await recordAgentAct(deps, caller, {
            act: caller.principal === agentGaii ? 'own_identity_removed' : 'identity_removed',
            name: parseGAII(agentGaii)?.agent ?? agentGaii, what: `${ref.system} ${ref.id}`, subject: agentGaii,
        });
    }
    return out;
}

/** Remove one identity. Who may is asked by removeIdentityFor. */
export async function removeIdentity(deps: IdentityDeps, agentGaii: string, system: string, id: string): Promise<IdentityOutcome> {
    return withKeyLock(lockKey(agentGaii), async () => {
        const agent = await loadAgent(deps, agentGaii);
        if (!agent) return { ok: false, code: 'AGENT_NOT_FOUND', message: 'Agent not found' };
        const current = agent.identities ?? [];
        const kept = current.filter(e => !sameEntry(e, system, id));
        if (kept.length === current.length) return { ok: false, code: 'NOT_FOUND', message: `The agent has no ${system} identity ${id}` };
        return writeIdentities(deps, agentGaii, kept);
    });
}

/**
 * The check a system will have when it has none yet, and the sentence that says so; null when
 * key on web applies (a did:web DID, or any system with an https address to fetch).
 */
export function plannedMethodFor(entry: Pick<AgentIdentity, 'system' | 'id' | 'url'>): { method: AgentIdentity['method'] | null; message: string } | null {
    const s = entry.system;
    if (s === 'did') {
        if (entry.id.startsWith('did:web:')) return null;
        return { method: 'key_on_web', message: 'The node checks a did:web DID now. Other DID methods are planned, through a DID resolver.' };
    }
    if (['entra', 'okta', 'oidc', 'google', 'auth0', 'keycloak'].includes(s)) {
        return { method: 'oidc', message: `A ${s} identity is planned to be checked with a token the ${s} issuer signs (OpenID Connect). That check is not built yet; the identity stays as given.` };
    }
    if (['spiffe', 'aws', 'ans', 'x509'].includes(s)) {
        return { method: 'certificate', message: `A ${s} identity is planned to be checked with a certificate from its trust domain. That check is not built yet; the identity stays as given.` };
    }
    if (s === 'erc8004') {
        return { method: 'chain', message: 'An ERC-8004 identity is planned to be checked against its registry on the chain. That check is not built yet; the identity stays as given.' };
    }
    if (['xai', 'openai', 'anthropic', 'mistral', 'gemini'].includes(s)) {
        return { method: null, message: `A model provider's id (${s}) has no way of checking planned yet; it stays as given.` };
    }
    if (s === 'ee-agent') {
        return { method: null, message: 'Estonia\'s agent code has no way of checking yet: the node adds one when the code is issued. It stays as given.' };
    }
    return null;
}

/** The agent's Ed25519 public key (stored base64, raw 32 bytes) as base64url without padding. */
export function agentKeyAsBase64Url(publicKey: string | undefined): string | null {
    if (!publicKey) return null;
    const raw = Buffer.from(publicKey, 'base64');
    if (raw.length !== 32) return null;
    return raw.toString('base64url');
}

const MAX_DEPTH = 6;

/** True when `doc` holds, at most six levels deep, a JWK { kty: OKP, crv: Ed25519, x }. */
export function holdsEd25519Key(doc: unknown, x: string, depth = 0): boolean {
    if (depth > MAX_DEPTH || doc === null || typeof doc !== 'object') return false;
    if (Array.isArray(doc)) return doc.some(item => holdsEd25519Key(item, x, depth + 1));
    const o = doc as Record<string, unknown>;
    if (o.kty === 'OKP' && o.crv === 'Ed25519' && typeof o.x === 'string' && trimEndOf(o.x, '=') === x) return true;
    return Object.values(o).some(v => holdsEd25519Key(v, x, depth + 1));
}

const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).host : url);

/**
 * Check one identity with key on web: fetch its document and look for the agent's own key.
 * Pass: `verified`, `key_on_web`, `verifiedAt` now, `checkError` cleared. Fail: the status stays and
 * `checkError` says why. A system whose check is not built answers METHOD_NOT_AVAILABLE and changes
 * nothing.
 */
export async function verifyIdentity(deps: IdentityDeps, agentGaii: string, system: string, id: string): Promise<VerifyOutcome> {
    const agent = await loadAgent(deps, agentGaii);
    if (!agent) return { ok: false, code: 'AGENT_NOT_FOUND', message: 'Agent not found' };
    const list = agent.identities ?? [];
    const at = list.findIndex(e => sameEntry(e, system, id));
    if (at < 0) return { ok: false, code: 'NOT_FOUND', message: `The agent has no ${system} identity ${id}` };
    const entry = list[at]!;

    const planned = plannedMethodFor(entry);
    if (planned) return { ok: false, code: 'METHOD_NOT_AVAILABLE', message: planned.message, plannedMethod: planned.method };

    const isDidWeb = entry.system === 'did';
    const url = isDidWeb ? didWebUrl(entry.id) : (entry.url ?? null);
    if (!url) {
        return { ok: false, code: 'INVALID_INPUT', message: isDidWeb
            ? 'This did:web DID does not name a host the node can fetch.'
            : 'This identity has no address to check. Add the https address of a document that holds this agent\'s public key (url).' };
    }
    if (!isHttpsUrl(url)) return { ok: false, code: 'INVALID_INPUT', message: 'The node fetches only https:// addresses.' };

    const key = agentKeyAsBase64Url(agent.publicKey);
    let host = hostOf(url);
    let checkError: string | undefined;
    if (!key) {
        checkError = 'This agent has no Ed25519 public key the node can compare';
    } else {
        const fetchJson = deps.fetchJson ?? defaultFetchJson();
        let res: { status: number; json: unknown; url?: string } | null = null;
        try {
            res = await fetchJson(url);
        } catch (err) {
            checkError = `Could not fetch ${host}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300);
        }
        // The host the document came from, after any redirect: the check proves the key is published there.
        if (res?.url) host = hostOf(res.url);
        if (res && !checkError) {
            if (res.status !== 200) checkError = `Could not fetch ${host}: it answered ${res.status}`;
            else if (res.json === null || typeof res.json !== 'object') checkError = `The document at ${host} is not JSON, or is larger than 256 kB`;
            else if (isDidWeb && (res.json as { id?: unknown }).id !== entry.id) checkError = `The DID document at ${host} names another DID`;
            else if (!holdsEd25519Key(res.json, key)) checkError = `The document at ${host} does not hold this agent's key`;
        }
    }

    // The fetch took time, and the agent chooses how slowly its server answers: the list is read again
    // under the lock and only this one entry is changed, so a removal or a report made meanwhile stays.
    return withKeyLock(lockKey(agentGaii), async (): Promise<VerifyOutcome> => {
        const fresh = (await loadAgent(deps, agentGaii))?.identities ?? [];
        const now = fresh.findIndex(e => sameEntry(e, system, id));
        if (now < 0) return { ok: false, code: 'NOT_FOUND', message: `The ${system} identity ${id} was removed while it was being checked` };
        const current = fresh[now]!;
        if ((current.url ?? '') !== (entry.url ?? '')) {
            return { ok: false, code: 'CONFLICT', message: 'The identity\'s address changed while it was being checked. Check it again.' };
        }
        const next: AgentIdentity = checkError
            ? { ...current, checkError }
            : { ...current, status: 'verified', method: 'key_on_web', verifiedAt: new Date().toISOString(), verifiedHost: host };
        if (!checkError) delete next.checkError;
        const written = await writeIdentities(deps, agentGaii, fresh.map((e, i) => (i === now ? next : e)));
        if (!written.ok) return written;
        return {
            ok: true, verified: !checkError, identity: next, identities: written.identities,
            message: checkError ?? checkedAtSentence(host),
        };
    });
}

/**
 * What a passed key-on-web check says: the host it read, not a bare "Checked". The check proves the
 * agent's key is published at that host; whether the host belongs to the claimed id is the reader's to
 * weigh (decision-an-agent-identity-check-shows-the-host-it-was-checked-at).
 */
export function checkedAtSentence(host: string): string {
    return `Checked at ${host}: the document there holds this agent's key.`;
}
