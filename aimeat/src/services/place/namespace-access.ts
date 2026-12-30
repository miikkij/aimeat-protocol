/**
 * @file src/services/place/namespace-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may read or write an `organism.{id}.*` key. Membership, the namespace role
 *   (meta = admin/creator write, a workspace's meta = its creator or an admin, shared = member,
 *   member.{owner} = self), the WORKSPACE role (viewer reads, contributor reads and writes, and it
 *   is the member's own permission, not an agent-only one) and the consent layer, in one function
 *   that takes a caller rather than an Express request.
 *
 *   WHY IT MOVED HERE. This rule lived entirely inside middleware/workspace-access.ts, which is
 *   RequestHandler-shaped, so only a road with a `req` could reach it. services/memory/write.ts —
 *   the shared write the MCP tools call — could therefore carry the FLOOR of the rule and nothing
 *   above it, and the August 2026 re-measurement found what that cost:
 *
 *     - a member holding only a VIEWER grant, or no grant at all, wrote another member's workspace
 *       content over MCP; revoking a contributor role stopped the web door and not the agent door
 *     - any active member rewrote organism.{id}.meta.workspaces — the registry every access decision
 *       reads — and so could add, rename or remove workspaces they do not administer
 *     - one member overwrote another member's private organism namespace
 *
 *   That is the shape the whole audit is about: a guard shaped like one door does not reach the
 *   other. The rule is the same rule for both now, and the middleware is a wrapper over it.
 * @structure
 *   - OrganismAccessCaller — the principal, its owner name and its roles
 *   - placeStopRefusal() — the place stop's refusal of a write, which the incoming webhooks ask too
 *   - checkOrganismNamespaceAccess() — a refusal, or null when the access is allowed
 *   - organismReadableRecords() — the records of a listing the caller may read under the same rule
 * @usage
 *   const refusal = await checkOrganismNamespaceAccess({ storage, config }, caller, key, 'write');
 *   if (refusal) return { ok: false, ...refusal };
 *   const shown = await organismReadableRecords({ storage, config }, callerContext, records);
 * @version-history
 *   2026-12-30 — organismReadableRecords asks a connected outside app's data areas first (ecoListedRecords),
 *     so a search finds none of its organism records after the owner takes the area away.
 *   2026-12-25 — A key of a private organism the caller has no relation to answers NOT_FOUND, as a key of
 *     a missing one does (services/place/known-to.ts; consumer accounts phase 1, row 7).
 *   2026-12-24 — The place stop's refusal names a lead's agent too as one that starts it again (security
 *     review, item 50.5c).
 *   2026-12-13 — A comment only: placeStopRefusal's doc names which company booking writes pass the stop
 *     (round 2 of F-2bbf6fb531).
 *   2026-12-13 — The place stop's refusal is placeStopRefusal, which an incoming webhook's row and record
 *     writes ask too: they decide as the owner in person and passed a stopped place (F-2bbf6fb531;
 *     decided 2026-12-13). The status, code and message are unchanged.
 *   2026-12-13 — A contributor grant's end date is asked through wsRoleInForce (place/roles.ts),
 *     the test the role listing asks too (coherence review 2026-12-13, C3).
 *   2026-12-12 — The agent policy's held structure write is asked about the value it writes (its digest)
 *     beside its key, and a manifest write stores what it changes for the approver
 *     (services/place/manifest-change.ts); a code path that asks again with the value
 *     (`valueFollows`) holds no structure write without one (wish-hyv-ksynt-pyynt-n-ytt-muutoksen-ja-kelpaa-vain-siihen).
 *   2026-12-12 — The agent policy's held publish is asked about the draft's holder, version and digest
 *     beside its key: a draft rewritten after the ask, even back to the same value, asks again (services/place/draft-binding.ts; unit review
 *     2026-12-10, F-9d2fa4f7f9).
 *   2026-12-07 — An approval the agent policy files for a workspace key stores the key it is about
 *     (`target`) and takes the requester's note (`opts.note`), so the approver reads what it is
 *     (services/organism/operations/approval-context.ts; wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 *   2026-12-05 — The contributor grant is read where the workspace's grants are filed: under the
 *     organism's own namespace for a workspace the organism holds itself (workspaceHolder,
 *     services/place/own-namespace.ts), so a member's write role outlives the creator's account.
 *   2026-12-03 — A write whose code path passes `opts.act` meets the organism's and the workspace's
 *     agent policy last (services/place/agent-policy.ts): an agent's act that the policy holds is
 *     refused with AGENT_APPROVAL_REQUIRED and an approval is filed. A probe passes no act and files
 *     nothing (wish-organismin-ja-ty-tilan-agenttis-nn-t-ja-kysy-ennen-kuin-toim).
 *   2026-11-21 — A write into a workspace record space meets the space's writeRole: `owner` is the
 *     workspace's creator or an organism admin, `admin` an organism admin, for the caller's person
 *     (services/place/write-role.ts, asked through fencedSpaceRefusal with the caller's owner).
 *     Ruled by the developer on 2026-11-21; incident mv6pffzu.
 *   2026-11-10 — An agent attached to the organism (agentGaiis) whose owner is an active member acts
 *     with the owner's rights when the organism admits every member's agent, as it already did when it
 *     admits only listed ones. The narrow participant rule (shared area, meta read) is for an attached
 *     agent whose owner is not a member, and its refusal says so and what to do. With agentAccess
 *     'all', the creator's own attached agent was refused every workspace write on aimeat.io
 *     (wish-organismiin-liitetty-agentti-ei-saa-menett-omistajansa-ty-ti).
 *   2026-11-08 — The contributor grant that opens a workspace's content is the role the node stamped
 *     (wsRoleOf in services/workspace-roles.ts), never the purpose text: a consent whose purpose a
 *     person typed as `workspace-contributor` gave write access. A grant past its end date opens
 *     nothing, before the expiry job marks it too.
 *   2026-10-21 — organismReadableRecords keeps the records of an organism that no longer exists in the
 *     listing, as the owner-scope reads returned them before 2026-10-20: there is no organism whose
 *     rule could refuse them. A barred agent of a live organism still loses that organism's records.
 *   2026-10-21 — organismReadableRecords reads storage through listingReads():the organism, the
 *     account, the membership, the owner's agents and each accessor's active consents once per
 *     listing instead of once per flat key. 1000 shared keys of one organism, an agent of a plain
 *     member with a consent: Postgres 11.2 → 0.04 ms a key (11 s → 41 ms a listing), SQLite 0.47 →
 *     0.02 ms; a creator's agent: Postgres 2.8 → 0.01 ms, SQLite 0.16 → 0.004 ms. The decisions are
 *     the same: checkOrganismNamespaceAccess still decides every key (capability-loss review).
 *   2026-10-20 — organismReadableRecords(): the read rule for a listing, which the owner-scope read
 *     and list paths of the memory route and the MCP memory tools ask. They returned organism records
 *     to an agent the organism does not admit (secaudit 2026-10, v57).
 *   2026-10-20 — A WORKSPACE ROLE IS A USER-LEVEL PERMISSION, so a member writing workspace CONTENT
 *     passes the same role test in person as through an agent: the caller is the workspace's
 *     registered creator, an organism manager, or holds an active `workspace-contributor` grant from
 *     the creator; a `viewer` grant reads only, and a member with no grant neither reads nor writes
 *     (Core 2026-11 COL-09, ruled by the developer on 2026-10-20). Until now isOwnerInPerson dropped
 *     the consent step for a human, so the role test ran for agents alone and any active member wrote
 *     any non-meta key of any workspace through POST /v1/memory, the draft and publish code paths and
 *     the row append and delete routes, while the READ gate already applied the role to them: the
 *     write was wider than the read (secaudit 2026-10, defect 1). The workspace's own meta namespace
 *     keeps its stricter creator-or-manager rule and its ACCESS_DENIED answer.
 *   2026-10-13 — The caller carries the session's `scopes`, and a write-mode check takes `write`,
 *     what a write to a workspace's manifest record stores. The fenced-space rule reads both: a
 *     session that covers `organism:direct` writes a fenced space directly, and a change to a fenced
 *     space's list is accepted only from the account holder in person or from such a session (ruled
 *     by the developer on 2026-10-13). An agent of the workspace's creator could store its own copy
 *     of the manifest through the memory write, and the newest copy of the creator's is the one that
 *     counts.
 *   2026-10-13 — A write into a record space that names extensions is refused to a caller that is
 *     not a person unless it arrives through one of them (services/place/fenced-space.ts, ruled by the
 *     developer on 2026-10-13). The caller carries `extension`, which only the workspace capability
 *     of an extension action sets; a refusal may carry `details`. An agent wrote records into an
 *     app's spaces with the plain write tools, past the checks of the app's own tool.
 *   2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   2026-09-28 — An organism that admits only listed agents refuses the others; a listed agent of an
 *     active member acts with the member's rights (services/organism-agent-access.ts).
 *   v1.0.0 -- 2026-08-11 -- Extracted from middleware/workspace-access.ts (security audit, MCP/REST
 *     drift): the consent layer, the meta.* admin rule and the member.* self-write rule reach every
 *     door instead of only the HTTP one.
 *   v1.1.0 -- 2026-09-24 -- A workspace's own meta namespace, `organism.{id}.w.{ws}.meta.*`, is
 *     written by the workspace's registered creator or an organism admin (secaudit 2026-09, A6-9).
 *     The admin rule matched the organism-level prefix only, and a human member skips the consent
 *     layer, so any active member stored a copy of a workspace's manifest under their own name; the
 *     manifest carries a row space's writeRole and app allowlist. The creator is read through
 *     findWorkspaceRegistration (services/workspace-meta.ts), which the consent step now shares.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, ConsentRecord } from '../../storage/interface.js';
import { matchesRecipient } from '../../storage/consent-recipient.js';
import { consentMatchPattern } from '../../storage/pattern-utils.js';
import { findWorkspaceRegistration } from './meta-read.js';
import { agentAccessOf, agentBarred, agentBarredMessage, attachedAsParticipant, participantRefusalMessage } from './agent-access.js';
import { isOwnerInPerson, parseGaiiLoose } from '../../utils/gaii.js';
import { fencedSpaceRefusal, type ManifestWrite } from './fenced-space.js';
import { wsRoleOf, wsRoleInForce } from './roles.js';
import { workspaceHolder } from './own-namespace.js';
import { knownOrganism } from './known-to.js';
import type { CallerContext } from '../caller-context.js';
import { readWorkspaceMetaRecord } from './meta-read.js';
import { gatePolicyFromManifest, loosensPolicy } from './gate-policy.js';
import { readOrganismMetaValue } from './record-helpers.js';
import { actOfKey, agentActHold, type AgentAct } from './agent-policy.js';
import { readDraftBinding } from './draft-binding.js';
import { describeManifestChange, manifestChangeSummary, valueDigest } from './manifest-change.js';
import { placeStopOf } from '../agent-record/stop-rules.js';
import { ecoListedRecords } from '../ecosystem-record/access.js';

/** The session asking, in the terms this rule decides on. */
export interface OrganismAccessCaller {
    /** The principal's own id: an agent GAII, a GHII, or an ecosystem id. */
    principal: string;
    /** The bare owner name behind that principal. Memberships are keyed by this, not by the GHII. */
    owner: string;
    /** The session's roles. isOwnerInPerson (utils/gaii.ts) reads the human principal from them. */
    roles: string[];
    /**
     * `installer/name` of the extension whose action makes this call, lower-cased. Set only by the
     * workspace capability of an extension action (services/extension/internal/workspace.ts), never from a
     * request: it is what lets a caller that is not a person write a record space that names the
     * extension (services/place/fenced-space.ts).
     */
    extension?: string;
    /**
     * The SESSION's scope words, as the token carries them. The fenced-space rule reads them: a
     * session that covers `organism:direct` writes a record space that names extensions directly,
     * and changes which extensions such a space names. A code path that hands none over is read as
     * not holding the word, which refuses.
     */
    scopes?: readonly string[];
}

/** What to answer when the access is refused. `status` and `code` match what the HTTP door sent. */
export interface OrganismAccessRefusal {
    status: number;
    code: 'AUTH_REQUIRED' | 'NOT_FOUND' | 'ACCESS_DENIED' | 'CONSENT_REQUIRED' | 'AGENT_APPROVAL_REQUIRED' | 'AGENT_APPROVAL_DECLINED' | 'PLACE_AGENTS_STOPPED';
    message: string;
    /** Set by the fenced-space refusal: the space and the extensions that open it. */
    details?: Record<string, unknown>;
}

/**
 * The place stop's refusal of a write into this organism, or null when its agents' work is not
 * stopped (services/agent-record/stop-rules.ts, point 10). The one answer every code path gives: the
 * namespace rule below for a caller that is not a person signed in, and the code paths that decide
 * as the owner in person but are not that person, which ask it themselves: an incoming webhook's
 * row write (services/workspace-rows/row-service.ts authorizeReceiver) and its record write
 * (services/receivers/receive.ts runRecords). A company booking writes on the row path too, and only
 * the visitor's confirmation, the owner's decision in person and the node's retention pass the stop;
 * an agent's decision meets it (RowCaller.passesPlaceStop, decided 2026-12-13). `organism` is passed
 * when the caller has read it already.
 */
export async function placeStopRefusal(
    storage: Pick<Storage, 'getOrganism'>, organismId: string, organism?: { name: string } | null,
): Promise<OrganismAccessRefusal | null> {
    const stop = placeStopOf(organismId);
    if (!stop) return null;
    const name = (organism ?? await storage.getOrganism(organismId))?.name ?? organismId;
    return {
        status: 409, code: 'PLACE_AGENTS_STOPPED',
        message: `The agents' work in ${name} is stopped since ${stop.at}, so an agent writes nothing there now. `
            + `${stop.until ? `It is a drill and ends by itself at ${stop.until}. ` : 'A lead of the place starts it again on the Organisms page, or a lead\'s agent that is not stopped does. '}`
            + 'Your work elsewhere goes on, and a person signed in can still write there.',
        details: { organism_id: organismId, stopped_at: stop.at, ...(stop.until ? { until: stop.until } : {}) },
    };
}

/**
 * May this caller touch this organism key?
 *
 * Returns null when the access is allowed, including for a key outside the `organism.` namespace,
 * which this rule has nothing to say about. `mode` separates reads from writes: the meta and member
 * namespaces are readable by every member and writable by fewer.
 *
 * `write` matters for one key, a workspace's manifest record: a code path that writes it says what
 * it stores, so the fenced-space rule can compare the manifest before and after. Without it a
 * write-mode check on that key is read as the removal of every fence (services/place/fenced-space.ts).
 */
export async function checkOrganismNamespaceAccess(
    deps: { storage: Storage; config: AimeatConfig },
    caller: OrganismAccessCaller,
    key: string,
    mode: 'read' | 'write',
    write?: ManifestWrite,
    /**
     * `act` is set by a code path that is about to write, never by a probe: the agent policy of the
     * organism and the workspace then decides whether the act waits for a person
     * (services/place/agent-policy.ts). 'auto' reads the act from the key. `note` is the
     * requester's note to the approver when the act waits (services/organism/operations/approval-context.ts).
     */
    opts?: {
        act?: AgentAct | 'auto'; note?: string;
        /**
         * The code path asks again with the value it writes (the PUT and PATCH routes of a memory key,
         * whose services ask with it): a structure write without a value is then not held here.
         */
        valueFollows?: boolean;
    },
): Promise<OrganismAccessRefusal | null> {
    const { storage, config } = deps;

    const match = /^organism\.([^.]+)\./.exec(key);
    if (!match) return null;
    const organismId = match[1];

    if (!caller.owner) {
        return { status: 401, code: 'AUTH_REQUIRED', message: 'Authentication required for workspace access' };
    }

    // A private organism the caller has no relation to answers as a missing one (known-to.ts).
    const organism = await knownOrganism(storage, organismId, {
        principal: caller.principal, owner: caller.owner,
        auth: { sub: caller.principal, owner: caller.owner, roles: caller.roles, scopes: [...(caller.scopes ?? [])] },
    });
    if (!organism) {
        return { status: 404, code: 'NOT_FOUND', message: `Organism not found: ${organismId}` };
    }

    // An organism that admits only listed agents treats every other agent as a non-member.
    if (agentBarred(organism, caller.principal)) {
        return { status: 403, code: 'ACCESS_DENIED', message: agentBarredMessage(organism, caller.principal) };
    }

    // THE AGENTS' WORK IN THIS PLACE IS STOPPED (services/agent-record/stop-rules.ts, point 10). The place's
    // lead stopped it, or a drill holds it for its agreed time: a write from any caller that is not a
    // person signed in is refused until a lead starts the work again. The agents go on elsewhere,
    // and a person writes here as before.
    if (mode === 'write' && !isOwnerInPerson(caller)) {
        const stopped = await placeStopRefusal(storage, organismId, organism);
        if (stopped) return stopped;
    }

    // Memberships are keyed by the BARE owner name — organisms.ts (join/leave/admin) and consent.ts
    // (organism resolution) both look membership up with the owner name, not the full GHII.
    const membership = await storage.getMembership(organismId, caller.owner);

    // An agent on the organism's list where every member's agent is admitted reads and writes the
    // shared namespace and reads meta in its own right. Past that area, an agent whose owner is NOT a
    // member gets nothing (an organism-level participant), and an agent whose owner IS an active
    // member acts with the owner's rights below, in both modes. Attaching an agent adds the area and
    // never takes a right away (attachedAsParticipant, 2026-11-10).
    if (agentAccessOf(organism) !== 'listed' && (organism.agentGaiis ?? []).includes(caller.principal)) {
        if (key.startsWith(`organism.${organismId}.shared.`)) return null;
        if (key.startsWith(`organism.${organismId}.meta.`) && mode === 'read') return null;
    }
    if (attachedAsParticipant(organism, caller.principal, membership)) {
        return { status: 403, code: 'ACCESS_DENIED', message: participantRefusalMessage(organism, caller.principal) };
    }

    const userGhii = await storage.getGHIIByOwner(caller.owner);
    if (!userGhii) {
        return { status: 403, code: 'ACCESS_DENIED', message: 'Not a member of this organism' };
    }

    if (!membership || membership.status !== 'active') {
        return { status: 403, code: 'ACCESS_DENIED', message: 'Not an active member of this organism' };
    }

    // An org manager already administers this organism's access, invites, export and archive, so
    // they need no per-workspace contributor consent on top.
    const isOrgManager = membership.role === 'creator' || membership.role === 'admin';

    const ownMemberPrefix = `organism.${organismId}.member.${caller.owner}.`;
    const isOwnMemberNamespace = key.startsWith(ownMemberPrefix);

    // A human owner-role session acting as an active member is the principal of the FLAT organism
    // namespace — it does not consent to itself there. The consent layer governs AGENT access and
    // cross-node sharing, and, for workspace content, the member's own role (see isWsContentWrite).
    const isHumanOwnerSession = isOwnerInPerson(caller);

    const wsMatch = /^organism\.[^.]+\.w\.([^.]+)\./.exec(key);
    const wsId = wsMatch ? wsMatch[1] : null;
    // A write into the workspace's own meta namespace needs to know the creator whoever is asking,
    // except an org manager, who passes that rule whatever the registry says.
    const isWsMetaWrite = wsId !== null && mode === 'write' && key.startsWith(`organism.${organismId}.w.${wsId}.meta.`);
    // A WRITE OF WORKSPACE CONTENT. The workspace role is a permission of the MEMBER, not a
    // restriction on their agents: a grant gives the owner `viewer` (read) or `contributor` (read
    // and write) and covers that owner's agents (Core 2026-11 COL-09). So the role test below runs
    // for a member signed in as themselves exactly as it runs for an agent. Meta is left out: it has
    // the stricter creator-or-manager rule further down, which stays the refusal a caller hears for
    // a meta key.
    const isWsContentWrite = wsId !== null && mode === 'write' && !isWsMetaWrite && !isOwnMemberNamespace;
    let wsCreator: string | null = null;
    let wsGrantHolder: string | null = null;
    if (wsId && (!isHumanOwnerSession || isWsContentWrite || (isWsMetaWrite && !isOrgManager))) {
        const registration = await findWorkspaceRegistration(storage, organismId, wsId);
        wsCreator = registration?.creator ?? null;
        // Where the workspace's grants are filed: under the organism for a workspace the organism
        // holds itself, else under its creator (services/place/own-namespace.ts).
        if (registration) wsGrantHolder = workspaceHolder(registration.record.ownerGaii, registration.creator, config.nodeId);
    }
    // The workspace's own creator holds every right in it, and an agent of theirs is that creator's
    // tool, so neither consents to itself. Every other member, in person or through an agent, holds
    // the granted contributor role or nothing.
    const isWorkspaceCreator = wsCreator !== null && wsCreator === caller.owner;

    const needsConsent = !isOwnMemberNamespace && !isWorkspaceCreator && !isOrgManager
        && !(isHumanOwnerSession && !isWsContentWrite);

    if (needsConsent) {
        let hasConsent = false;

        if (wsId) {
            // Workspace CONTENT: the creator's 'contributor' ROLE grant, and only that, so the
            // creator can revoke write by removing the grant. A 'viewer' grant is read-only and does
            // not match here. The role is granted to the OWNER, so all their agents inherit it.
            // The role is the one the node stamped (wsRoleOf), never the purpose a person typed: a
            // purpose of `workspace-contributor` gave write access until 2026-11-08. A grant past
            // its end date writes nothing, even before the expiry job marks it.
            if (wsGrantHolder) {
                const creatorGhii = wsGrantHolder;
                const recipient = `ghii:${caller.owner}@${config.nodeId}`;
                const pattern = `organism.${organismId}.w.${wsId}.**`;
                const nowMs = Date.now();
                const grants = await storage.listConsents(creatorGhii, { status: 'active' });
                hasConsent = grants.some(c => c.dataPattern === pattern && c.recipient === recipient
                    && wsRoleOf(c) === 'contributor' && wsRoleInForce(c, nowMs));
            }
        } else {
            // Flat organism namespace: the writer's own contribution consent, owned by the member's
            // OWNER GHII or one of their agents, whichever made the grant.
            const ownerGhii = `${caller.owner}@${config.nodeId}`;
            const agents = await storage.getAgentsByOwner(caller.owner);
            const accessorPattern = `organism.${organismId}`;
            for (const accessor of [ownerGhii, ...agents.map(a => a.gaii)]) {
                if ((await storage.findMatchingConsents(accessor, key, accessorPattern)).length > 0) { hasConsent = true; break; }
            }
        }

        if (!hasConsent) {
            return {
                status: 403, code: 'CONSENT_REQUIRED',
                message: `Active consent required for organism workspace access (key: ${key})`,
            };
        }
    }

    // Meta namespace: every member reads it, only an admin or the creator writes it. It holds the
    // workspace registry that every access decision above reads, so a plain member writing here
    // would be deciding who may write everywhere else.
    if (key.startsWith(`organism.${organismId}.meta.`) && mode === 'write') {
        if (membership.role !== 'admin' && membership.role !== 'creator') {
            return { status: 403, code: 'ACCESS_DENIED', message: 'Admin access required for meta namespace' };
        }
    }

    // A workspace's own meta namespace, the same rule one level down: every member with access reads
    // it, and the workspace's registered creator or an org manager writes it. It holds the manifest,
    // which carries each row space's writeRole and app allowlist, and the share record, which decides
    // what the public reads. A memory key is unique per owner, so a member's write here never
    // overwrote the creator's record: it stored a second copy beside it for a reader to take. A
    // workspace nobody registered has no creator, and only a manager writes its meta.
    if (isWsMetaWrite && !isOrgManager && wsCreator !== caller.owner) {
        return {
            status: 403, code: 'ACCESS_DENIED',
            message: 'Only the workspace\'s creator or an organism admin may write its meta namespace',
        };
    }

    // Member namespace: every member reads it, only its owner writes it.
    const memberMatch = /^organism\.[^.]+\.member\.([^.]+)\./.exec(key);
    if (memberMatch && mode === 'write') {
        if (memberMatch[1] !== caller.owner) {
            return { status: 403, code: 'ACCESS_DENIED', message: 'Cannot write to another member\'s workspace' };
        }
    }

    // A record space that names extensions takes the write of a caller that is not a person only
    // through one of them (services/place/fenced-space.ts), and then the space's writeRole holds for the
    // caller's person (services/place/write-role.ts, asked by the same call). Asked last, so every refusal above is still
    // the one a caller hears first, and with the real key: the space is matched by its namespace
    // prefix. The account holder in person returns from it before the manifest is read, and so does
    // a session whose scopes cover organism:direct. The same call protects the workspace's manifest
    // record: a write to it that changes the list of a fenced space is accepted from those two only.
    if (mode === 'write' && wsId) {
        const fenced = await fencedSpaceRefusal({ storage, config },
            { principal: caller.principal, owner: caller.owner, roles: caller.roles, scopes: caller.scopes, extension: caller.extension },
            organismId, wsId, { key }, write);
        if (fenced) return fenced;
    }

    // The organism's and the workspace's agent policy (services/place/agent-policy.ts), asked last
    // and only by a code path that is about to write (`opts.act`), never by a probe that asks whether
    // a write would be allowed: a probe that filed an approval would ask a person about nothing.
    if (mode === 'write' && opts?.act) {
        const act = opts.act === 'auto' ? actOfKey(key, caller.owner) : opts.act;
        if (act) {
            const base = key.replace(/\.(draft|latest|version\.\d+)$/, '');
            // A publish is asked about the draft as it is now, by its holder, version and digest: a
            // draft rewritten after the ask, even back to the same value, is a different ask, which
            // waits again (unit review 2026-12-10, F-9d2fa4f7f9; the version found by change-prover).
            const draft = act === 'publish' ? await readDraftBinding(storage, base) : null;
            // A structure write is bound to the value it writes: an approval of one value passes no
            // other (2026-12-12; the key alone was the ask before, so an approval passed any value the
            // same agent wrote to that key). A code path that knows no value yet and asks again with it
            // (`valueFollows`: the PUT and PATCH routes, whose services ask with the value) holds
            // nothing here, so the person is asked once, about the value.
            const after = act === 'structure' && write && 'after' in write ? write.after : undefined;
            if (act === 'structure' && after === undefined && opts.valueFollows) return null;
            const isManifestKey = act === 'structure' && after !== undefined
                && base === (wsId ? `organism.${organismId}.w.${wsId}.meta.manifest` : `organism.${organismId}.meta.manifest`);
            const before = isManifestKey ? await storedManifestOf({ storage, config }, organismId, wsId) : undefined;
            const change = isManifestKey ? describeManifestChange(before, after) : undefined;
            const loosens = act === 'structure' && isManifestKey
                && loosensPolicy(gatePolicyFromManifest(before), gatePolicyFromManifest(after));
            const shortKey = key.replace(/^organism\.[^.]+\.(w\.[^.]+\.)?/, '').replace(/\.(draft|latest)$/, '');
            const place = wsId ? 'workspace' : 'organism';
            const held = await agentActHold({ storage, config }, caller, {
                orgId: organismId, wsId,
                // A manifest write is bound to the manifest stored now as well, which its description
                // compares with: a manifest changed after the approval asks again.
                parts: after !== undefined ? { key: base, ...(isManifestKey ? { before: valueDigest(before) } : {}), after: valueDigest(after) }
                    : draft ? { key: base, draft: { owner: draft.owner, version: draft.version, digest: draft.digest } } : base,
                // A workspace item's key, for the approval inbox to describe it to the approver.
                ...(wsId && base.startsWith(`organism.${organismId}.w.${wsId}.`) && !base.startsWith(`organism.${organismId}.w.${wsId}.meta.`) ? { target: { key: base } } : {}),
                ...(change ? { change } : {}),
                ...(opts.note ? { note: opts.note } : {}),
                act: loosens ? 'escalate' : act,
                // What the person reads on the approval: what a manifest change does, or the record
                // inside its workspace, without the organism and workspace ids the approval names.
                summary: change
                    ? `${loosens ? `let AIs do more without asking in this ${place}; ` : ''}${manifestChangeSummary(change, place)}`
                    : `${act === 'structure' ? 'change the structure:' : act === 'write' ? 'write the draft' : act} ${shortKey}`,
            });
            if (held) return { ...held, code: held.code as 'AGENT_APPROVAL_REQUIRED' | 'AGENT_APPROVAL_DECLINED' };
        }
    }

    return null;
}

/**
 * The manifest that counts now, of the workspace or of the organism: what a write of the manifest
 * record is compared with, for whether it lets agents do more and for what it changes. A write that
 * names no value is not compared; the manifest route asks updateWorkspaceMeta, which holds the value.
 */
async function storedManifestOf(deps: { storage: Storage; config: AimeatConfig }, orgId: string, wsId: string | null): Promise<unknown> {
    return wsId
        ? (await readWorkspaceMetaRecord(deps.storage, orgId, wsId, 'meta.manifest', deps.config.nodeId))?.value
        : readOrganismMetaValue(deps.storage, orgId, 'meta.manifest');
}

/** The caller of organismReadableRecords: the session's CallerContext (services/caller-context.ts). */
export type OrganismListCaller = Pick<CallerContext, 'kind' | 'inPerson' | 'principalView'>;

/**
 * The records of a listing this caller may read under the organism rule: every key outside the
 * `organism.` namespace, and each organism key checkOrganismNamespaceAccess admits in read mode.
 * Order is kept.
 *
 * WHY. The rule ran as Express middleware on the `:key` memory routes only, so an agent an organism
 * with agentAccess 'listed' did not admit was refused GET /v1/memory/:key and read the same record
 * through GET /v1/memory?owner_scope=true, aimeat_memory_read and aimeat_memory_list (secaudit
 * 2026-10, v57). The owner-scope read and list paths ask this.
 *
 * WHO IS EXEMPT. The owner in person and an app grant of the owner: both read the owner's records as
 * the owner does (services/owner-scope/scope-read.ts readsAsOwner), and an organism the owner left, or one
 * that was deleted, must not hide the owner's own records from their own listing.
 *
 * AN ORGANISM THAT NO LONGER EXISTS has no rule to apply, so its records stay in the listing, as they
 * did before this function: the owner-scope reads returned them, and v57 is about an organism that
 * does not admit the caller, not about one that is gone.
 *
 * ONE CHECK PER DECISION. An organism a caller is barred from ('listed' without this agent) refuses
 * all its keys after one organism read. A workspace key's answer is the same for every
 * key of that workspace, so it is asked once per workspace. A key of the flat namespace (shared,
 * meta, member.{owner}) is asked on its own, because a consent there matches the key itself.
 *
 * ONE STORAGE READ PER FACT. Each flat key is still decided by checkOrganismNamespaceAccess, the one
 * rule, but over listingReads(): the organism, the account, the membership, the owner's agents and
 * each accessor's active consents are read once per listing, not once per key. Measured 2026-10-21
 * on 1000 shared keys of one organism, for an agent of a plain member: 11.2 ms a key on Postgres
 * (11 s for the listing) and 0.47 ms on SQLite before; see the version history for after.
 */
export async function organismReadableRecords<T extends { key: string }>(
    deps: { storage: Storage; config: AimeatConfig },
    caller: OrganismListCaller,
    records: readonly T[],
): Promise<T[]> {
    if (caller.inPerson || caller.kind === 'app') return [...records];
    // A connected outside app is asked its data areas first, also for an organism that is gone.
    if (caller.kind === 'ecosystem') records = await ecoListedRecords(deps.storage, caller.principalView.principal, records);
    if (!records.some(r => r.key.startsWith('organism.'))) return [...records];
    deps = { ...deps, storage: listingReads(deps.storage) };
    const organisms = new Map<string, 'gone' | 'barred' | 'open'>();
    const decided = new Map<string, boolean>();
    const out: T[] = [];
    for (const record of records) {
        const org = /^organism\.([^.]+)\./.exec(record.key);
        if (!org) { out.push(record); continue; }
        let state = organisms.get(org[1]);
        if (state === undefined) {
            const organism = await deps.storage.getOrganism(org[1]);
            state = !organism ? 'gone' : agentBarred(organism, caller.principalView.principal) ? 'barred' : 'open';
            organisms.set(org[1], state);
        }
        if (state === 'gone') { out.push(record); continue; }
        if (state === 'barred') continue;
        const group = /^organism\.[^.]+\.w\.[^.]+\./.exec(record.key)?.[0] ?? record.key;
        let admitted = decided.get(group);
        if (admitted === undefined) {
            admitted = !(await checkOrganismNamespaceAccess(deps, caller.principalView, record.key, 'read'));
            decided.set(group, admitted);
        }
        if (admitted) out.push(record);
    }
    return out;
}

/**
 * The storage the organism rule reads, for the length of ONE listing: the reads it repeats per key
 * are answered once and kept, everything else passes through untouched. It holds nothing between
 * calls, so a revoked consent or a removed member counts from the next listing on.
 *
 * findMatchingConsents is answered from the accessor's active consents, read once, with the same
 * matchers the providers use (matchesRecipient, consentMatchPattern) and the same expiry test. The
 * providers also mark an expired row while they read; here an expired row is only left out, and
 * the next provider read marks it.
 */
function listingReads(storage: Storage): Storage {
    const kept = new Map<string, Promise<unknown>>();
    const once = <R>(key: string, read: () => Promise<R>): Promise<R> => {
        if (!kept.has(key)) kept.set(key, read());
        return kept.get(key) as Promise<R>;
    };
    const activeConsents = (owner: string) => once(`consents\u0000${owner}`, () => storage.listConsents(owner, { status: 'active' }));
    const reads: Partial<Record<keyof Storage, unknown>> = {
        getOrganism: (id: string) => once(`organism\u0000${id}`, () => storage.getOrganism(id)),
        getGHIIByOwner: (owner: string) => once(`ghii\u0000${owner}`, () => storage.getGHIIByOwner(owner)),
        getMembership: (id: string, owner: string) => once(`membership\u0000${id}\u0000${owner}`, () => storage.getMembership(id, owner)),
        getAgentsByOwner: (owner: string) => once(`agents\u0000${owner}`, () => storage.getAgentsByOwner(owner)),
        listConsents: (owner: string, opts?: { status?: 'active' | 'revoked' | 'expired'; recipient?: string }) =>
            opts?.status === 'active' && opts.recipient === undefined ? activeConsents(owner) : storage.listConsents(owner, opts),
        findMatchingConsents: async (owner: string, key: string, accessorGaii: string): Promise<ConsentRecord[]> => {
            const now = new Date().toISOString();
            const accessor = parseGaiiLoose(accessorGaii);
            return (await activeConsents(owner)).filter(c => !(c.expires && c.expires < now)
                && matchesRecipient(c.recipient, accessorGaii, accessor.owner, accessor.node)
                && consentMatchPattern(c.dataPattern, key));
        },
    };
    return new Proxy(storage, {
        get(target, prop, receiver) {
            if (typeof prop === 'string' && prop in reads) return reads[prop as keyof Storage];
            const value = Reflect.get(target, prop, receiver) as unknown;
            return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
    });
}
