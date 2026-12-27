/**
 * @file src/services/consent/write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Granting and revoking a consent, once, for every surface that can do it.
 *
 *   WHY THIS FILE EXISTS. `POST /v1/consent` and `aimeat_consent_grant` are the same capability, and
 *   they had drifted in three ways that all matter for a record whose whole job is to say who may
 *   read somebody's data:
 *
 *     - REST validates the recipient against seven accepted shapes; the MCP tool accepted any
 *       string, so an agent could store a consent naming a recipient no access check will ever
 *       match — a grant that reads as permission in the list and grants nothing, or worse, matches
 *       more than the owner meant.
 *     - REST writes an audit entry for every grant and revoke; the MCP tool wrote none, so a
 *       consent changed through an agent left no trace in the trail that exists to answer "who was
 *       given access to what, and when".
 *     - REST refreshes the federation directory when a `federation`-scoped consent changes; the MCP
 *       tool did not, so a grant made by an agent stayed invisible to peers until something else
 *       happened to trigger a refresh.
 *
 *   One capability, one implementation, whatever the interface — CLAUDE.md, Backend.
 * @structure
 *   - VALID_RECIPIENT_PATTERNS — the eight shapes a recipient may take
 *   - CONSENT_PUBLISH_KIND — the publish-request kind a consent to everyone is filed as
 *   - grantConsent() / revokeConsent() — the whole sequence, gate first
 *   - consentGranted() — what follows a stored consent, on every path that stores one
 *   - ensureConsentGranted() — grant once, for a path with its own gate (organism and workspace shares)
 * @usage
 *   const out = await grantConsent({ storage, config }, caller, input);
 *   if (!out.ok) return renderRefusal(out);   // each door renders its own way
 * @version-history
 *   2026-12-27 — accountConsentHolders starts its direct storage read first.
 *   2026-12-26 — revokeConsent answers 404 for a consent the caller has no relation to (known-to.ts).
 *   2026-12-25 — A consent is stored only while its giver's and its recipient's accounts are the ones they
 *     were when it was asked for (security review portion 58, C1): 410 ACCOUNT_GONE otherwise.
 *   2026-12-25 — An absent reach is DEFAULT_CONSENT_REACH (`local`); the default no longer asks the version.
 *   2026-12-26 — isExtensionPermission: such a row is withdrawn by the person in person only, and is not
 *     counted against CONSENT_QUOTA. Every other consent is granted and withdrawn as before.
 *   2026-12-25 — The notices of a grant and a withdrawal open the Data Wallet; the link named no page.
 *   2026-12-23 — `deps.after`: a grant made inside a storage transaction leaves its audit row, event and
 *     refresh for after the commit (security review portion 48).
 *   2026-12-14 — A consent to everyone (recipient `*`) is held to the label cap of each record, file and
 *     board it opens, before the publish gate and before anything is stored: past the cap it answers 409
 *     LABEL_CAPS_AUDIENCE with the cap's message, and the owner's audience exception still lets it
 *     through (services/consent/everyone-cap.ts; decision of 2026-12-14). A named reader is not asked.
 *   2026-12-13 — grantConsent and ensureConsentGranted stamp a consent to an organism with whether its
 *     giver is an active member (`givenAsMember`), so a consent given as a member ends with the
 *     membership (services/consent/internal/organism-member.ts; decision 9 of 2026-12-13).
 *   2026-12-13 — The ceiling of CONSENT_QUOTA counts the consents in force, not every row ever made
 *     (security review M3, decision 3).
 *   2026-12-13 — consentGranted: the trail row, the directory and live refresh and the feed event after
 *     a stored consent, which grantConsent and every path with its own gate now run; ensureConsentGranted
 *     (from services/workspace/operations/gate.ts) grants once and runs it for a knowledge package shared with an
 *     organism and a workspace contribution share, which left no trace and wrote a second row on a
 *     second contribute (coherence review C1, C2).
 *   2026-12-13 — accountConsentHolders also names the account's scoped access tokens and ecosystem apps:
 *     a consent one of them gave was missing from the person's consent list, Data Wallet and trail
 *     (security review F-61ff514be6). The person could already revoke it by its id.
 *   2026-12-06 — A workspace the organism holds: its creator and the organism's managers give a role
 *     with a consent again (filed under the organism, where the write check reads it), see those
 *     grants in the account's list (managedPlaceConsents) and withdraw them (managesPlaceConsent).
 *   2026-11-19 — accountConsentHolders(): the account and its agents, the identities its consents are
 *     filed under, read once for the consents and the trail of the Data Wallet (feature audit 1.4).
 *   2026-11-09 — listAccountConsents reads the account's and every agent's consents in one IN query
 *     (listConsentsForAgents), in the same order: one query per agent was 81 at 79 agents.
 *   2026-11-08 — A grant takes an explicit `role`, read (the default) or write, and the purpose text
 *     decides nothing (services/workspace-roles.ts consentWsRole, before any write): write is the
 *     contributor role on one workspace, for one person on this node, filed under the workspace's
 *     creator, and any other write is refused with the reason. The role is stamped as metadata.wsRole,
 *     which a caller cannot set. A purpose typed as `workspace-contributor` gave write access.
 *   2026-11-08 — Revoking a named share runs the steps after a share ended (parties/shares.ts
 *     sharesEnded): a Dataspace agreement made on a share offer that stood on it ends
 *     (secaudit2026nov08 round 14b).
 *   2026-11-01 — A grant of `datapkg:<name>` to a GHII is a named share to a person on another AIMEAT
 *     node (services/parties/shares.ts normalizeVisitorShare): an account of this node is refused, and
 *     party:manage, the package, the pin and the end are checked as for a party share (WP9c).
 *   2026-11-01 — A recipient may be an outside party, party:<owner>/<name>@<node> (the eighth shape): a
 *     named share of one data package (services/parties/shares.ts normalizePartyShare checks the party,
 *     the package, the version, the expiry and party:manage before any write, and files it under the
 *     owner's GHII with the reach local and the metadata the node writes; plan doc-mvwxcas3dom3, D3.1).
 *   2026-10-20 — A consent whose recipient is `*` asks the publish gate (services/publishing/publish-gate.ts),
 *     the same question a raise to public asks: a scoped agent without publish:public files a
 *     request for the owner and nothing is opened. The only gate was consent:manage, which every
 *     wildcard scope carries, so the same world-readable state had two doors with two permission
 *     words (secaudit 2026-10, grantConsent:wildcard-recipient-skips-publish-gate).
 *   2026-10-20 — The member-directory refresh is notifyDirectoryChange() (services/catalogue/directory.ts),
 *     not the optional onDirectoryChange only the REST route passed: a federation consent revoked
 *     through aimeat_consent_revoke left the person listed (secaudit 2026-10,
 *     consent-write:revoke-directory-refresh-optional).
 *   2026-10-15 — A grant stamps metadata.collection_method from ConsentCaller.collectionMethod, which
 *     the consent receipt reads (feature-list audit #161).
 *   2026-10-15 — The consent_granted and consent_revoked account events go to the owner's GHII (ownerGhiiOf) on both REST and MCP; the consent record keeps the identity it was filed under (feature-list audit #44).
 *   v1.3.0 — 2026-10-15 — accountHoldsConsent and listAccountConsents: a consent is the account's on both
 *     doors, and revokeConsent admits the account for a consent filed under one of its agents
 *     (feature-list audit 40).
 *   v1.2.0 — 2026-10-12 — The reach is decided here for both surfaces (Core 2026-11 AUTHZ-18): `local`,
 *     `federation` or `auth`; `private` and `dmz` are stored as `local`, counted and named on the
 *     response; an absent reach is `federation` before 4.0.0 and `local` from it (utils/consent-reach.ts).
 *   v1.1.1 — 2026-10-05 — hasScope is scopeIsCovered (secaudit 2026-10, C3).
 *   v1.1.0 — 2026-08-11 — Security audit H-2: the owner/operator bypass in gate() now excludes agent
 *     and ecosystem sessions, matching requireScope. Agent tokens carried the owner's roles until
 *     today, so the bypass applied to principals whose consent:manage the owner had withheld.
 *   v1.0.0 — 2026-08-10 — Initial (August 2026 audit step 3, option B: shared service, gate inside).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, ConsentRecord } from '../../storage/interface.js';
import { recipientMeansEveryone } from './consent.js';
import { auditDataAccess } from '../consent-audit/audit.js';
import { emitChange } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import { recordAccountEvent } from '../account/events.js';
import { accountsNow } from '../account/late-write.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { isOwnerInPerson, isSameOwner, localAccountName, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { PERSON_PERMISSION_PURPOSE } from '../extension-record/person-space-key.js';
import {
    CONSENT_REACH_ALIAS_REMOVED_IN, CONSENT_REACH_INPUTS, consentReachOf, DEFAULT_CONSENT_REACH, isConsentReachAlias,
} from '../../utils/consent-reach.js';
import { noteDeprecatedUse, removedFrom } from '../telemetry/deprecation.js';
import { COLLECTION_METHOD_KEY } from '../consent-audit/mydata-receipt.js';
import { notifyDirectoryChange } from '../catalogue/directory.js';
import { callerFromAuth } from '../caller-context.js';
import { fileAsk, publishAskOf, publishRequestedBody } from '../publish-requests/ask.js';
import { isNamedShare, normalizePartyShare, normalizeVisitorShare, packageOfPattern, sharesEnded } from '../parties/shares.js';
import { consentWsRole, WS_ROLE_KEY } from '../place/roles.js';
import { loadOwnerAgents, loadOwnerEcoApps } from '../owner-scope/owner-identity.js';
import { organismNamespace, isOrganismNamespace, isAnOrganismNamespace } from '../place/own-namespace.js';
import { findWorkspaceRegistration } from '../place/meta-read.js';
import { givenAsMemberStamp } from './internal/organism-member.js';
import { everyoneConsentCapRefusal } from './everyone-cap.js';
import { knowsConsent } from './known-to.js';

/** Max consent records per owner. Shared so the two doors cannot disagree about the ceiling. */
export const CONSENT_QUOTA = 100;

/** A person's permission for an extension's data use, kept as a consent row (services/extension/person-permission.ts). */
export const isExtensionPermission = (c: Pick<ConsentRecord, 'purpose' | 'recipient'>): boolean =>
    c.purpose === PERSON_PERMISSION_PURPOSE && c.recipient.startsWith('extension:');

/**
 * The shapes a recipient may take. Anything else is a grant that no access check will match, which
 * is worse than a refusal: it sits in the owner's list looking like permission.
 */
export const VALID_RECIPIENT_PATTERNS = [
    /^\*$/,                      // everyone
    /^organism\.\S+$/,           // an organism
    /^ghii:\S+@\S+$/,            // one person
    /^domain:\S+$/,              // a domain glob
    /^node:\S+$/,                // one node
    /^[^*][^:]*#[^@]+@.+$/,      // one agent  (agent#owner@node)
    /^[^#@*:]+@[^@]+$/,          // one owner  (owner@node)
    // One outside party of the owner (services/parties/contract.ts): party:<owner>/<name>@<node>. Matched
    // only by that exact party (storage/consent-recipient.ts), never by a ghii:, owner or wildcard form.
    /^party:[a-z0-9][a-z0-9_.-]{0,63}\/[a-z0-9][a-z0-9-]{0,39}@[a-z0-9][a-z0-9.-]{0,252}$/,
];

/**
 * Whether the account `account` (a person's GHII) holds the consent filed under `consentOwner`: it is
 * filed under the account itself, or under one of the account's agents. A consent is the account's
 * whichever door filed it; REST filed an agent's under the agent's GAII until 2026-10-15, and those
 * rows stay the account's to see and revoke (feature-list audit 40).
 */
export function accountHoldsConsent(account: string, consentOwner: string): boolean {
    return consentOwner === account || (!account.includes('#') && isSameOwner(consentOwner, account));
}

/**
 * The identities a consent of the account is filed under: the account itself and, for a person's
 * GHII, every agent of theirs, every scoped access token of theirs (its own `apptester-…` identity)
 * and every ecosystem app of theirs. Each of them can give a consent under its own identity, and the
 * person's list, Data Wallet and trail read exactly these holders, so one left out is a grant the
 * person cannot see (security review F-61ff514be6). One query per kind, whatever the number of each.
 * An agent's, a token's or an app's identity names itself only.
 */
export async function accountConsentHolders(storage: Storage, account: string): Promise<string[]> {
    const name = localAccountName(account);
    if (!name || account.includes('#')) return [account];
    const [pats, agents, ecoApps] = await Promise.all([
        // Revoked tokens too: a consent a token gave stays the person's grant after the token ends,
        // so it stays in their list, where they can withdraw it. The direct storage call is first: one
        // that throws at once then leaves no read behind that nobody waits for.
        storage.listPats(name, { includeRevoked: true }), loadOwnerAgents(storage, name), loadOwnerEcoApps(storage, name),
    ]);
    // A full-access token acts as the account itself (its gaii is the GHII), so only the others add one.
    const others = [...agents.map(a => a.gaii), ...pats.map(p => p.gaii), ...ecoApps.map(e => e.geai)];
    return [account, ...new Set(others.filter(g => g && g !== account))];
}

/**
 * The account's consents: those filed under it and under any of its agents, oldest rows included.
 * `holders` is accountConsentHolders(account) when the caller has read it already.
 */
export async function listAccountConsents(
    storage: Storage, account: string, opts: { status?: 'active' | 'revoked' | 'expired'; recipient?: string } = {},
    holders?: string[],
): Promise<ConsentRecord[]> {
    const all = holders ?? await accountConsentHolders(storage, account);
    // Then the role grants the account manages on workspaces the organism holds (filed under the
    // organism, managedPlaceConsents), so the person who gave one sees it and can withdraw it.
    const placeHeld = await managedPlaceConsents(storage, account, opts);
    if (all.length <= 1) return [...await storage.listConsents(account, opts), ...placeHeld];
    // One IN query for the account and every agent (one per agent was 81 at 79 agents); each list is
    // newest first as listConsents orders it, the account's own first.
    const byOwner = await storage.listConsentsForAgents(all, opts);
    return [...all.flatMap(g => byOwner[g] ?? []), ...placeHeld];
}

/** The workspace a consent's pattern names in its organism (`organism.<org>.w.<ws>.**`), or null. */
function placeWorkspaceOf(consent: Pick<ConsentRecord, 'ownerGaii' | 'dataPattern'>): { org: string; ws: string } | null {
    if (!isAnOrganismNamespace(consent.ownerGaii)) return null;
    const m = /^organism\.([^.*]+)\.w\.([^.*]+)\.\*\*$/.exec(consent.dataPattern);
    return m && isOrganismNamespace(consent.ownerGaii, m[1]!) ? { org: m[1]!, ws: m[2]! } : null;
}

/**
 * Whether `account` manages a consent filed under an organism's own namespace: a role grant on one of
 * that organism's workspaces, and the account is an active creator or admin of the organism or the
 * workspace's creator. An agent's identity manages none (as accountHoldsConsent, a person's own act).
 */
export async function managesPlaceConsent(
    storage: Storage, account: string, consent: Pick<ConsentRecord, 'ownerGaii' | 'dataPattern'>,
): Promise<boolean> {
    const place = placeWorkspaceOf(consent);
    const name = place && !account.includes('#') ? localAccountName(account) : null;
    if (!place || !name) return false;
    const m = await storage.getMembership(place.org, name);
    if (!m || m.status !== 'active') return false;
    if (m.role === 'creator' || m.role === 'admin') return true;
    return (await findWorkspaceRegistration(storage, place.org, place.ws))?.creator === name;
}

/**
 * The role grants filed under the own namespace of each organism the account is an active member of,
 * on a workspace the account manages (managesPlaceConsent). A workspace the organism holds keeps its
 * grants under the organism (services/place/roles.ts grantHolder); without this its creator and
 * the organism's managers no longer saw the grants they gave, nor could withdraw them.
 */
async function managedPlaceConsents(
    storage: Storage, account: string, opts: { status?: 'active' | 'revoked' | 'expired'; recipient?: string },
): Promise<ConsentRecord[]> {
    const name = account.includes('#') ? null : localAccountName(account);
    if (!name) return [];
    const out: ConsentRecord[] = [];
    for (const m of (await storage.listMembershipsByGhii(name)).filter(x => x.status === 'active')) {
        for (const c of await storage.listConsents(organismNamespace(m.organismId), opts)) {
            if (await managesPlaceConsent(storage, account, c)) out.push(c);
        }
    }
    return out;
}

export interface ConsentCaller {
    /** The GHII the consent belongs to, already resolved from the session. */
    ownerGaii: string;
    scopes: string[];
    roles: string[];
    /**
     * How the consent is being given, in the receipt's words (consentCollectionMethod in
     * services/consent-audit/mydata-receipt.ts). Stamped as metadata.collection_method on a grant; a caller's own
     * metadata cannot set that key (feature-list audit #161).
     */
    collectionMethod?: string;
}

export interface ConsentGrantInput {
    recipient: string;
    dataPattern: string;
    purpose: string;
    /**
     * The reach as the caller sent it: `local`, `federation`, `auth`, or the deprecated `private` and
     * `dmz`, which are stored as `local`. Absent: `local` (DEFAULT_CONSENT_REACH).
     */
    scope?: string;
    /** Absolute ISO expiry, or null for indefinite. */
    expires?: string | null;
    metadata?: Record<string, unknown>;
    /**
     * What the recipient may do: `read` (absent) or `write`. Write is the contributor role on one
     * workspace, for one person on this node, filed under the workspace's creator; any other `write`
     * is refused (consentWsRole in services/place/roles.ts). The purpose never decides it.
     */
    role?: unknown;
}

export type ConsentResult<T> =
    | { ok: true; value: T }
    | {
        ok: false; status: number; code: string; message: string;
        /**
         * Set with code PUBLISH_REQUESTED: nothing was granted, and the owner has been asked. A door
         * that wants to show more than the message reads the request id and the approve address here.
         */
        publishRequest?: ReturnType<typeof publishRequestedBody>;
    };

/** What a consent to everyone is filed as while it waits for the owner (publish-requests/). */
export const CONSENT_PUBLISH_KIND = 'consent' as const;

/** The recipient that means everyone, the anonymous reader included. */
const EVERYONE = '*';

/** The deps every write here takes. */
export interface ConsentWriteDeps {
    storage: Storage;
    config: AimeatConfig;
    /**
     * No longer read. The member-directory refresh is notifyDirectoryChange() (services/catalogue/directory.ts),
     * which runs whoever made the change: the REST route passed this callback and the MCP tool and the
     * expiry job did not, so a person who withdrew through their AI stayed listed. Still accepted so
     * the callers that pass it compile; remove the argument when each of them is next touched.
     */
    onDirectoryChange?: () => void;
    /**
     * For a grant made inside a storage transaction: takes what follows the stored consent (consentGranted),
     * and the caller runs it after the commit. Absent: grantConsent runs it itself.
     */
    after?: (follow: () => Promise<void>) => void;
}

/** Does this session carry the scope? scopeIsCovered, the rule requireScope applies (C3). */
const hasScope = (scopes: string[], needed: string): boolean => scopeIsCovered(scopes, needed);

type ConsentRefusal = Extract<ConsentResult<never>, { ok: false }>;

/** An agent or ecosystem session: a SCOPED principal, which never rides its owner's role. */
function isScopedPrincipal(caller: ConsentCaller): boolean {
    return caller.roles.includes('agent') || caller.roles.includes('ecosystem');
}

function gate(caller: ConsentCaller): ConsentRefusal | null {
    // The owner/operator bypass, and the exclusion requireScope carries with it: an agent or
    // ecosystem session is a SCOPED principal and never rides its owner's role, whatever else its
    // role list says. The exclusion was missing (audit H-2), and POST /v1/auth/token was copying the
    // owner's owner/operator roles onto agent tokens, so an agent without consent:manage could
    // still rewrite who may read the owner's data, which is the one record whose whole job is to
    // answer that question.
    const privileged = !isScopedPrincipal(caller)
        && (caller.roles.includes('owner') || caller.roles.includes('operator'));
    if (privileged || hasScope(caller.scopes, 'consent:manage')) return null;
    return {
        ok: false, status: 403, code: 'SCOPE_DENIED',
        message: 'Changing who may read your data needs the "consent:manage" permission, which this session does not have.',
    };
}

/**
 * Everyone-readable is everyone-readable whichever door opens it, so a consent whose recipient is
 * `*` asks the publish gate that a raise to public asks (services/publishing/publish-gate.ts). The owner in
 * person passes, an agent or app holding publish:public passes, and anything else files a request
 * for the owner and grants nothing. Null when the consent may go ahead.
 *
 * `consent:manage` alone is not that permission: it is inside every wildcard scope, and
 * `publish:public` is deliberately outside all of them (utils/scope-coverage.ts).
 */
async function wildcardPublishRefusal(
    deps: ConsentWriteDeps, caller: ConsentCaller, input: ConsentGrantInput, reach: string,
): Promise<Extract<ConsentResult<never>, { ok: false }> | null> {
    if (input.recipient !== EVERYONE) return null;
    const ctx = { storage: deps.storage, config: deps.config };
    // An identity of another node names no account here (localAccountOf), and the gate has nobody
    // on this node to ask for it, so it is told so rather than asked about.
    const foreign = localAccountOf(caller.ownerGaii) === null;
    const gateCaller = callerFromAuth({
        sub: caller.ownerGaii, owner: localAccountName(ownerGhiiOf(caller.ownerGaii)),
        roles: [...caller.roles], scopes: [...caller.scopes], federated: foreign,
    }, deps.config.nodeId, deps.storage);
    const ask = publishAskOf(ctx, gateCaller);
    if (ask.kind === 'allowed') return null;
    if (ask.kind === 'refused') return { ok: false, status: ask.status, code: ask.code, message: ask.message };

    const filed = await fileAsk(ctx, gateCaller.owner, ask.requester, {
        kind: CONSENT_PUBLISH_KIND,
        target: {
            namespace: caller.ownerGaii, pattern: input.dataPattern, purpose: input.purpose, reach,
            ...(input.expires ? { expires: input.expires } : {}),
        },
        title: `the records matching ${input.dataPattern}, to anyone`,
        name: input.dataPattern,
        change: { field: 'recipient', from: null, to: EVERYONE },
    });
    if (!filed.ok) {
        return {
            ok: false, status: 403, code: 'PUBLISH_NOT_ASKED',
            message: `Nothing was opened, and the owner could not be asked: ${filed.message}`,
        };
    }
    const body = publishRequestedBody(ctx, filed);
    return { ok: false, status: 403, code: 'PUBLISH_REQUESTED', message: body.next_step, publishRequest: body };
}

/**
 * The identity a consent's recipient names: a person or an agent, whose account's erasure takes the
 * consent away. None for everyone, an organism, a party, a node or a domain.
 */
function recipientAccount(recipient: unknown): string[] {
    if (typeof recipient !== 'string') return [];
    const identity = recipient.startsWith('ghii:') ? recipient.slice('ghii:'.length) : recipient;
    return /^[^*:\s]+@[^@]+$/.test(identity) ? [identity] : [];
}

/** Grant one consent. The order is REST's order, which is the one with the audit entry in it. */
export async function grantConsent(
    deps: ConsentWriteDeps,
    caller: ConsentCaller,
    asked: ConsentGrantInput,
): Promise<ConsentResult<ConsentRecord>> {
    const { storage } = deps;
    // What is granted: the request, or for a party recipient the request as normalizePartyShare completed it.
    let input = asked;

    const denied = gate(caller);
    if (denied) return denied;
    const accounts = await accountsNow(storage, caller.ownerGaii, recipientAccount(asked.recipient));

    if (!input.dataPattern || !input.recipient || !input.purpose) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'data_pattern, recipient, and purpose are required' };
    }
    if (!VALID_RECIPIENT_PATTERNS.some(p => p.test(input.recipient))) {
        return {
            ok: false, status: 400, code: 'INVALID_RECIPIENT',
            message: input.recipient.startsWith('party:')
                ? 'A party recipient is party:<owner>/<party name>@<node>: the party name is lowercase letters, digits and dashes.'
                : 'recipient must be "*", a GAII, a party (party:<owner>/<name>@<node>), or prefixed with "organism.", "ghii:", "domain:", or "node:"',
        };
    }
    // A named share to an outside party (services/parties/shares.ts): the party, the package, the
    // version, the expiry and party:manage are checked here, before anything is written, and the share is
    // filed under the owner's GHII with the metadata the node writes and the reach `local`.
    let fileUnder = caller.ownerGaii;
    if (input.recipient.startsWith('party:')) {
        const share = await normalizePartyShare({ storage, config: deps.config }, caller, input);
        if (!share.ok) return share;
        fileUnder = share.fileUnder;
        input = { ...input, scope: share.scope, expires: share.expires, metadata: share.metadata };
    } else if (packageOfPattern(input.dataPattern)) {
        // A named share of a data package to a person on another AIMEAT node, by their home GHII: the
        // same checks as a party share, and the visitor whose home GHII is exactly this one reads it.
        const share = await normalizeVisitorShare({ storage, config: deps.config }, caller, input);
        if (!share.ok) return share;
        fileUnder = share.fileUnder;
        input = { ...input, scope: share.scope, expires: share.expires, metadata: share.metadata };
    }
    // The reach (Core 2026-11 AUTHZ-18): one of three, the two older names stored as `local`, and the
    // default `local`, so a consent made without a reach never makes a record replicable.
    if (input.scope !== undefined && !(CONSENT_REACH_INPUTS as readonly string[]).includes(input.scope)) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'scope (the reach) is "local", "federation" or "auth".' };
    }
    if (isConsentReachAlias(input.scope) && removedFrom(CONSENT_REACH_ALIAS_REMOVED_IN)) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: `The reach "${input.scope}" was removed in ${CONSENT_REACH_ALIAS_REMOVED_IN}; send "local".` };
    }
    if (isConsentReachAlias(input.scope)) {
        noteDeprecatedUse({
            kind: 'consent_reach_alias', removedIn: CONSENT_REACH_ALIAS_REMOVED_IN, successor: 'local',
            notice: `A consent was granted with the reach "${input.scope}", an older name for "local"; it is stored as "local".`,
        });
    }
    const reach = input.scope === undefined ? DEFAULT_CONSENT_REACH : consentReachOf(input.scope);

    // What the recipient may do, from the explicit `role` and never from the purpose text, decided
    // before anything is stored: a `write` that no write check would read is refused with the reason.
    const wsRole = await consentWsRole(storage, deps.config.nodeId, fileUnder, input);
    if (!wsRole.ok) return wsRole;
    // A role on a workspace the organism holds is filed under the organism, where the write check
    // reads it (consentWsRole names that holder only for the workspace's creator or an organism manager).
    if (wsRole.fileUnder) fileUnder = wsRole.fileUnder;

    // Recipient `*` opens what it matches to everyone, so it is held to the label cap of each record,
    // file and board it opens, as a write that widens one to public is (services/consent/everyone-cap.ts;
    // decision of 2026-12-14). Asked before the publish gate, so a refused consent files no request,
    // and here, because REST, the MCP tool and an approved consent request all reach this function.
    // `domain:*` names every node's accounts, so it is a consent to everyone here too (recipientMeansEveryone).
    if (recipientMeansEveryone(input.recipient)) {
        const capped = await everyoneConsentCapRefusal(deps, fileUnder, input.dataPattern,
            { principal: caller.ownerGaii, kind: isScopedPrincipal(caller) ? 'ai' : 'human' }, 'consent to everyone');
        if (capped) return capped;
    }

    // Recipient `*` is the anonymous reader too, so it meets the publish gate before anything is
    // stored. Asked here and not at each door, because both doors reach this one function.
    const notOurs = await wildcardPublishRefusal(deps, caller, input, reach);
    if (notOurs) return notOurs;

    // The ceiling counts the consents in force, as the Data Wallet shows them: a revoked or ended
    // consent grants nothing, and nothing deletes its row, so counting every row refused a person
    // who had withdrawn many while the page said "5 / 100" (security review M3, decision 3).
    // A permission for an extension is one row per extension the person allowed, made on its own page,
    // and does not use up the room for these.
    const existing = (await storage.listConsents(fileUnder, { status: 'active' })).filter(c => !isExtensionPermission(c));
    if (existing.length >= CONSENT_QUOTA) {
        return {
            ok: false, status: 413, code: 'QUOTA_EXCEEDED',
            message: `Maximum ${CONSENT_QUOTA} consent records per owner`,
        };
    }

    const now = new Date().toISOString();
    // The node's stamp of how the consent was given wins over anything the caller sent under the
    // same key: the receipt reads it as fact (feature-list audit #161). The workspace role is the
    // node's stamp too: a caller's own `wsRole` is dropped, and the one decided above is written.
    const { [WS_ROLE_KEY]: _callerRole, ...callerMeta } = input.metadata ?? {};
    void _callerRole;
    const stamped: Record<string, unknown> = {
        ...callerMeta,
        ...(caller.collectionMethod ? { [COLLECTION_METHOD_KEY]: caller.collectionMethod } : {}),
        ...(wsRole.wsRole ? { [WS_ROLE_KEY]: wsRole.wsRole } : {}),
        // A role filed under the organism names its giver, as the workspace-access grant does: the
        // members list shows it, and a non-member's access lasts while the giver is a member.
        ...(wsRole.fileUnder ? { grantedBy: localAccountName(caller.ownerGaii) } : {}),
        // An organism consent records whether its giver was a member, so it ends with that membership
        // (services/consent/internal/organism-member.ts; decision 9 of 2026-12-13).
        ...(await givenAsMemberStamp(storage, fileUnder, input.recipient)),
    };
    const metadata = input.metadata || Object.keys(stamped).length ? stamped : undefined;
    const consent = await accounts.write(() => storage.createConsent({
        id: randomUUID(),
        ownerGaii: fileUnder,
        dataPattern: input.dataPattern,
        recipient: input.recipient,
        purpose: input.purpose,
        scope: reach,
        expires: input.expires ?? null,
        status: 'active',
        grantedAt: now,
        revokedAt: null,
        ...(metadata ? { metadata } : {}),
    }));

    const follow = (): Promise<void> => consentGranted(deps, caller.ownerGaii, consent);
    if (deps.after) deps.after(follow); else await follow();
    return { ok: true, value: consent };
}

/**
 * What follows a stored consent, whichever code path stored it: the grant row in the trail, the
 * directory refresh for a federation consent, the live refresh and the `consent_granted` event in the
 * person's feed. grantConsent runs it, and so does every path that writes a consent with its own gate
 * (a knowledge package contributed or imported to an organism, a workspace contribution share), which
 * left no trace before (coherence review C1). `actorGaii` is the identity that gave it.
 */
export async function consentGranted(
    deps: Pick<ConsentWriteDeps, 'storage' | 'config'>, actorGaii: string, consent: ConsentRecord,
): Promise<void> {
    const { storage } = deps;
    // The trail that answers "who was given access to what, and when". The MCP tool wrote nothing
    // here, so a consent granted by an agent was invisible to it.
    await auditDataAccess(storage, consent.id, consent.ownerGaii, consent.recipient, consent.dataPattern, 'grant', true);

    // A federation consent decides who is in the member directory, so the index hears it from the
    // change itself. It depended on the caller passing onDirectoryChange, which only the REST route did.
    if (consent.scope === 'federation') notifyDirectoryChange();
    emitChange('consent');

    // Giving someone access to your data is exactly the kind of thing you want a durable record of,
    // and the audit trail above is the operator's copy rather than the person's. The feed belongs to
    // the PERSON: REST resolves an agent session to the agent's GAII and the MCP tool to the owner's
    // GHII, so the event is filed under ownerGhiiOf() on both, whichever identity the consent itself
    // is filed under (feature-list audit #44).
    void recordAccountEvent(storage, {
        ownerGhii: ownerGhiiOf(actorGaii),
        kind: 'consent_granted',
        actorGaii,
        subject: consent.id,
        link: '/v1/profile?tab=dataWallet',
        data: { who: consent.recipient, what: consent.dataPattern },
    }, deps.config);
}

/**
 * Grant `ownerGaii`'s consent of `dataPattern` to `recipient` unless an active one with the same
 * pattern and recipient is already in place, and run consentGranted for a new one. For the paths
 * that write a consent with their own gate: an organism share of a knowledge package, a workspace
 * contribution share. A second call made after the first one ended writes no second active row, so
 * one withdrawal in the Data Wallet ends the share (coherence review C2). Two calls at the same moment
 * can still both write, because the read and the create are two steps; the person then sees two rows
 * and withdraws both. The answer is the consent in place and whether it is new.
 */
export async function ensureConsentGranted(
    deps: Pick<ConsentWriteDeps, 'storage' | 'config'>,
    actorGaii: string,
    want: { ownerGaii: string; dataPattern: string; recipient: string; purpose: string },
): Promise<{ consent: ConsentRecord; created: boolean }> {
    // An organism can hold the workspace the consent is about, and it is no account.
    const accounts = await accountsNow(deps.storage, isAnOrganismNamespace(want.ownerGaii) ? null : want.ownerGaii, recipientAccount(want.recipient));
    const existing = (await deps.storage.listConsents(want.ownerGaii, { status: 'active' }))
        .find(c => c.dataPattern === want.dataPattern && c.recipient === want.recipient);
    if (existing) return { consent: existing, created: false };
    const stamp = await givenAsMemberStamp(deps.storage, want.ownerGaii, want.recipient);
    const consent = await accounts.write(() => deps.storage.createConsent({
        id: randomUUID(), ownerGaii: want.ownerGaii, dataPattern: want.dataPattern, recipient: want.recipient,
        purpose: want.purpose, scope: 'local', expires: null, status: 'active',
        grantedAt: new Date().toISOString(), revokedAt: null,
        ...(Object.keys(stamp).length ? { metadata: stamp } : {}),
    }));
    await consentGranted(deps, actorGaii, consent);
    return { consent, created: true };
}

/** Revoke one consent. Ownership is checked here rather than by the caller, for the same reason. */
export async function revokeConsent(
    deps: ConsentWriteDeps,
    caller: ConsentCaller,
    consentId: string,
): Promise<ConsentResult<{ id: string; revokedAt: string }>> {
    const { storage } = deps;

    const denied = gate(caller);
    if (denied) return denied;

    const consent = await storage.getConsent(consentId);
    const missing: ConsentRefusal = { ok: false, status: 404, code: 'NOT_FOUND', message: `Consent not found: ${consentId}` };
    if (!consent) return missing;
    if (!accountHoldsConsent(caller.ownerGaii, consent.ownerGaii) && !(await managesPlaceConsent(storage, caller.ownerGaii, consent))) {
        if (!(await knowsConsent(storage, consent, caller.ownerGaii))) return missing;
        return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'Only the consent owner can revoke' };
    }
    // What a person allowed an extension is theirs to withdraw, as it was theirs to give (services/extension/person-permission.ts).
    if (isExtensionPermission(consent) && !isOwnerInPerson(caller)) {
        return { ok: false, status: 403, code: 'OWNER_ONLY', message: 'The person withdraws what they allowed an extension themselves, signed in, in the Data Wallet.' };
    }

    const now = new Date().toISOString();
    await storage.updateConsent(consentId, { status: 'revoked', revokedAt: now });
    await auditDataAccess(storage, consentId, consent.ownerGaii, consent.recipient, consent.dataPattern, 'revoke', true);
    // A Dataspace agreement made on a share offer stood on this share: it ends with it.
    if (isNamedShare(consent)) await sharesEnded(storage, ownerGhiiOf(consent.ownerGaii));

    // Withdrawing is the half that must not be missed: the person is in the directory with their
    // display name, bio, city and coordinates until the index hears about it.
    if (consent.scope === 'federation') notifyDirectoryChange();
    emitChange('consent');
    void recordAccountEvent(storage, {
        ownerGhii: ownerGhiiOf(consent.ownerGaii),
        kind: 'consent_revoked',
        actorGaii: caller.ownerGaii,
        subject: consent.id,
        link: '/v1/profile?tab=dataWallet',
        data: { who: consent.recipient, what: consent.dataPattern },
    }, deps.config);

    logger.debug('consent revoked', { consentId, owner: consent.ownerGaii });
    return { ok: true, value: { id: consentId, revokedAt: now } };
}
