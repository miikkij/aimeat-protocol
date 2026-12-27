/**
 * @file src/services/mandate/check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The check of a mandate: is it genuine, and where does it stand now. checkMandate
 *   answers for a mandate this node signed (GET /v1/mandates/:id, public); checkRemoteMandate reads
 *   another node's check address and verifies that node's signature itself.
 *
 *   WHAT A VERIFIER MUST CHECK, and what this file checks for it:
 *     1. The signature. The answer carries the attestation (id, payload, payload_hash, seal). The
 *        payload hashes to payload_hash, and both halves of the seal (Ed25519, ML-DSA-65) verify over
 *        `aimeat-attest:{id}:{payload_hash}` against the keys the signing node publishes at
 *        /.well-known/aimeat. The payload's `node` is that node's id.
 *     2. The standing, which only the signing node knows: in force, withdrawn, expired, or the agent
 *        no longer holds a permission the mandate names (narrowed) or is gone (agent_removed). Read
 *        it from the check address every time; it is not in the signed body.
 *     3. The presenter. The payload names one agent (`agent`) and its key (`agent_key`). The caller
 *        that shows the mandate must be that agent: on a channel where a node authenticates the
 *        sender, compare the sender with `agent`; otherwise the presentation token in the address
 *        (`?p=`), which this node mints only for that agent's own authenticated call, says for which
 *        audience and when it was presented. The verifier compares the audience with itself.
 *
 *   NOTHING HERE WRITES ON AN ANONYMOUS READ, with one exception that needs the agent's own token:
 *   a check that carries a valid presentation counts as one check of that presentation, once an hour
 *   however often the address is read.
 * @structure loadMandate · StandingNow · standingNow · checkMandate · checkRemoteMandate · RemoteCheck
 * @usage const view = await checkMandate({ storage, config }, id, req.query.p);
 * @version-history
 *   v1.1.0 — 2026-12-15 — Security review: a remote mandate is genuine only with the keys of the node
 *     it names (this node's own book, or the keys held for a federation or genesis peer, read at that
 *     node's own address); any web server could publish keys under any node id, this node's included.
 *     A deactivated account's mandates answer withdrawn (account_disabled) until it is reactivated, and
 *     a closed account's, or one whose name a later account holds, answer withdrawn (account_closed).
 *     One presentation adds to the check count once an hour. A check address whose id does not decode
 *     answers 400, not 500.
 *   2026-12-15 — The keys held for a node count only for an active federation peer at the member or
 *     genesis tier, or an active genesis peer: a packages-only peer is registered under a node id its
 *     registrant names, and a suspended peer's keys no longer vouch for it.
 *   v1.0.1 — 2026-12-06 — The remote check's answer is read under its ceiling (readBodyCapped); it was read whole first.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 4).
 */
import { createHash } from 'node:crypto';
import { getAttestation, verifyAttestation, attestMessage, canonicalJson, type AttestationRecord } from '../attestation/attestation.js';
import { CommerceError } from '../../commerce/errors.js';
import { verify } from '../../auth/keypair.js';
import { ML_DSA_65, mlDsaVerify } from '../../auth/node-pq-key.js';
import { safeFetch } from '../../utils/url-validator.js';
import { readBodyCapped } from '../../utils/read-capped.js';
import { logger } from '../../utils/logger.js';
import { localAccountName } from '../../utils/gaii.js';
import { coerceTier, tierCeiling } from '../federation-record/tiers.js';
import { readBook, updateBook, standingOf, madeAfter } from './book.js';
import { readPresentation, type Presentation } from './internal/presentation-token.js';
import {
    CHECK_COUNT_WINDOW_MS, MANDATE_KIND, MANDATE_TYPE, MAX_COUNTED_CHECKS, MandateError, checkUrlOf,
    type MandateBody, type MandateDeps, type MandateStanding, type MandateWithdrawnBecause,
} from './types.js';

/** What the node enforces itself, and what it only states for the counterparty to read. */
const NODE_CHECKS = ['signature', 'validity', 'withdrawal', 'agent_permissions', 'agent_identity'] as const;
const STATED_ONLY = ['what', 'limit', 'in_name_of'] as const;

function bodyOf(att: AttestationRecord): MandateBody | null {
    const p = att.payload as Partial<MandateBody> | null;
    return att.kind === MANDATE_KIND && p && p.type === MANDATE_TYPE && typeof p.agent === 'string' && typeof p.issuer === 'string'
        ? p as MandateBody : null;
}

/** The signed mandate with this id, or NOT_FOUND: the answer for a missing record and for a record of another kind. */
export async function loadMandate(deps: MandateDeps, id: string): Promise<{ att: AttestationRecord; body: MandateBody }> {
    let att: AttestationRecord;
    try {
        att = await getAttestation(deps.storage, id);
    } catch (err) {
        if (err instanceof CommerceError) throw new MandateError(404, 'NOT_FOUND', 'There is no mandate at this address.');
        throw err;
    }
    const body = bodyOf(att);
    if (!body) throw new MandateError(404, 'NOT_FOUND', 'There is no mandate at this address.');
    return { att, body };
}

export interface StandingNow {
    state: MandateStanding;
    missing: string[];
    withdrawnAt: string | null;
    /** Set when the account, not the owner's withdrawal, ended the mandate. */
    withdrawnBecause: MandateWithdrawnBecause | null;
}

/**
 * Where a signed mandate stands now, from the owner's book, the agent record and the account.
 *
 * THE ACCOUNT THAT ASKED FOR IT. A mandate speaks for its issuing account, so it is in force only
 * while that account is: an account the operator deactivated answers withdrawn (account_disabled,
 * dated when it was deactivated) and its mandates are in force again once it is reactivated; an
 * account that is gone, or whose name now belongs to an account made after the signature, answers
 * withdrawn (account_closed).
 */
export async function standingNow(deps: MandateDeps, id: string, body: MandateBody): Promise<StandingNow> {
    const [book, agent, owner] = await Promise.all([
        readBook(deps.storage, body.issuer), deps.storage.getAgent(body.agent), deps.storage.getOwner(localAccountName(body.issuer)),
    ]);
    const entry = book.mandates.find(m => m.id === id);
    const now = Date.now();
    if (!entry) {
        // The book has no entry: it left the book after its end, or the record is gone. Without the
        // entry the node cannot say a withdrawal did not happen, so it never answers in force.
        return { state: Date.parse(body.valid_until) <= now ? 'expired' : 'withdrawn', missing: [], withdrawnAt: null, withdrawnBecause: null };
    }
    const standing = standingOf(entry, agent ?? null, now);
    if (standing.state !== 'withdrawn' && standing.state !== 'expired' && standing.state !== 'prepared') {
        if (!owner || madeAfter(owner.createdAt, entry.validFrom ?? body.valid_from)) {
            return { state: 'withdrawn', missing: [], withdrawnAt: null, withdrawnBecause: 'account_closed' };
        }
        if (owner.disabledAt) return { state: 'withdrawn', missing: [], withdrawnAt: owner.disabledAt, withdrawnBecause: 'account_disabled' };
    }
    return { ...standing, withdrawnAt: entry.withdrawnAt ?? null, withdrawnBecause: null };
}

/**
 * Count one check of a presentation in the issuer's book: once per presentation in
 * CHECK_COUNT_WINDOW_MS, however often its address is read, so the count says how many
 * presentations were checked and a reader of the address cannot drive writes into the book.
 */
async function countCheck(deps: MandateDeps, issuer: string, id: string, jti: string): Promise<void> {
    await updateBook(deps.storage, issuer, (b) => {
        const entry = b.mandates.find(m => m.id === id);
        if (!entry) return null;
        const now = Date.now();
        const fresh = (at: string): boolean => now - Date.parse(at) < CHECK_COUNT_WINDOW_MS;
        const seen = entry.countedChecks?.[jti];
        if (seen && fresh(seen)) return null;
        const at = new Date(now).toISOString();
        const kept = Object.entries(entry.countedChecks ?? {})
            .filter(([k, t]) => k !== jti && fresh(t))
            .sort((x, y) => y[1].localeCompare(x[1]))
            .slice(0, MAX_COUNTED_CHECKS - 1);
        const countedChecks = Object.fromEntries([[jti, at], ...kept]);
        return { ...b, mandates: b.mandates.map(m => (m.id === id ? { ...m, checked: m.checked + 1, lastCheckedAt: at, countedChecks } : m)) };
    });
}

/**
 * The public answer for one mandate this node signed. `token` is the presentation from the address
 * (`?p=`), when there is one: a valid one for this mandate is named in the answer and counted.
 */
export async function checkMandate(deps: MandateDeps, id: string, token?: string | null): Promise<Record<string, unknown>> {
    const { att, body } = await loadMandate(deps, id);
    const [genuine, standing, agent] = await Promise.all([
        verifyAttestation(deps.storage, att), standingNow(deps, id, body), deps.storage.getAgent(body.agent),
    ]);
    let presented: Record<string, unknown> | null = null;
    if (token) {
        const presentation: Presentation | null = await readPresentation(token);
        const ok = presentation !== null && presentation.mid === id && presentation.agent === body.agent;
        presented = presentation !== null && ok
            ? { valid: true, agent: presentation.agent, audience: presentation.audience, presented_at: presentation.at }
            : { valid: false };
        if (presentation !== null && ok) {
            await countCheck(deps, body.issuer, id, presentation.jti)
                .catch((err: unknown) => { logger.warn('mandate: a check could not be counted', { id, error: String(err) }); });
        }
    }
    return {
        mandate: {
            id, node: body.node, agent: body.agent, agent_name: agent?.displayName || agent?.name || body.agent.split('#')[0],
            agent_key: body.agent_key, issuer: body.issuer, in_name_of: body.in_name_of, what: body.what,
            permissions: body.permissions, limit: body.limit, valid_from: body.valid_from, valid_until: body.valid_until,
        },
        state: standing.state,
        in_force: genuine && standing.state === 'in_force',
        genuine,
        ...(standing.withdrawnAt ? { withdrawn_at: standing.withdrawnAt } : {}),
        ...(standing.withdrawnBecause ? { withdrawn_because: standing.withdrawnBecause } : {}),
        ...(standing.missing.length ? { missing_permissions: standing.missing } : {}),
        presentation: presented,
        node_checks: NODE_CHECKS,
        stated_only: STATED_ONLY,
        opens_nothing: true,
        attestation: { id: att.id, kind: att.kind, payload: att.payload, payload_hash: att.payloadHash, seal: att.seal, message: attestMessage(att.id, att.payloadHash) },
        node_keys_url: `${deps.config.baseUrl.replace(/\/+$/, '')}/.well-known/aimeat`,
        check_url: checkUrlOf(deps, id),
    };
}

export interface RemoteCheck {
    id: string;
    url: string;
    node: string;
    body: MandateBody;
    state: MandateStanding;
    genuine: boolean;
    /**
     * The node the mandate names is one this node holds keys for (itself, a federation peer or a
     * genesis peer). False: nothing here ties the keys at the address to that node, so `genuine` is false.
     */
    nodeKnown: boolean;
    /** What the signing node said of the presentation in the address, when the address had one. */
    presentation: { valid: boolean; agent?: string; audience?: string; presented_at?: string } | null;
}

const REMOTE_MAX_BYTES = 256 * 1024;
const STATES: readonly MandateStanding[] = ['in_force', 'withdrawn', 'expired', 'narrowed', 'agent_removed'];

async function readJson(url: string): Promise<Record<string, unknown>> {
    const res = await safeFetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    // Read under the ceiling: an answer past it is not read further.
    const bytes = await readBodyCapped(res, REMOTE_MAX_BYTES);
    if (bytes === null) throw new MandateError(502, 'CHECK_FAILED', 'The check address answered more than a mandate holds.');
    const text = bytes.toString('utf8');
    if (!res.ok) throw new MandateError(res.status === 404 ? 404 : 502, res.status === 404 ? 'NOT_FOUND' : 'CHECK_FAILED', `The check address answered ${res.status}.`);
    try {
        const parsed = JSON.parse(text) as { data?: unknown };
        return (parsed && typeof parsed.data === 'object' && parsed.data ? parsed.data : parsed) as Record<string, unknown>;
    } catch {
        throw new MandateError(502, 'CHECK_FAILED', 'The check address did not answer a mandate record.');
    }
}

/** Read one address, with a failure to reach it answered as CHECK_FAILED. */
async function readOrFail(url: string): Promise<Record<string, unknown>> {
    try {
        return await readJson(url);
    } catch (err) {
        if (err instanceof MandateError) throw err;
        throw new MandateError(502, 'CHECK_FAILED', `The check address could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
}

type RemoteAttestation = { id?: string; kind?: string; payload?: unknown; payload_hash?: string; seal?: AttestationRecord['seal'] };

/** The signed record a check address answered, or CHECK_FAILED for anything that is not the mandate `id`. */
function recordOf(answer: Record<string, unknown>, id: string): { att: RemoteAttestation; body: MandateBody } {
    const att = (answer.attestation ?? {}) as RemoteAttestation;
    const body = att.payload as MandateBody | undefined;
    if (!body || body.type !== MANDATE_TYPE || att.kind !== MANDATE_KIND || att.id !== id || typeof body.agent !== 'string') {
        throw new MandateError(502, 'CHECK_FAILED', 'The check address did not answer a mandate record.');
    }
    return { att, body };
}

/** The standing and the presentation a check address answered. */
function answeredOf(answer: Record<string, unknown>): Pick<RemoteCheck, 'state' | 'presentation'> {
    const state = STATES.includes(answer.state as MandateStanding) ? answer.state as MandateStanding : 'withdrawn';
    const p = answer.presentation as RemoteCheck['presentation'] | undefined;
    return { state, presentation: p && typeof p === 'object' ? { valid: p.valid === true, agent: p.agent, audience: p.audience, presented_at: p.presented_at } : null };
}

/**
 * The address and keys of a node this node holds keys for: an active federation peer at a tier that may
 * vouch for a person (member or genesis, the tiers a federated sign-in accepts), or an active genesis
 * peer. A contact or visiting link, and a packages-only peer, which a package grant registers under a
 * node id of the registrant's choosing, do not bind the node id to the key, so they are not known nodes.
 */
async function knownNode(deps: MandateDeps, nodeId: string): Promise<{ origin: string; publicKey: string; pqPublicKey: string | null } | null> {
    if (!nodeId) return null;
    const stored = await deps.storage.getFederationPeer(nodeId);
    const peer = stored?.status === 'active' && tierCeiling(coerceTier(stored.tier)).allowFederatedAuth ? stored : null;
    const genesis = peer?.url && peer.publicKey ? null : await deps.storage.getGenesisPeerByNodeId(nodeId);
    const row = peer?.url && peer.publicKey
        ? { url: peer.url, publicKey: peer.publicKey, pq: peer.pqPublicKey ?? null }
        : genesis?.status === 'active' && genesis.genesisUrl && genesis.publicKey ? { url: genesis.genesisUrl, publicKey: genesis.publicKey, pq: genesis.pqPublicKey ?? null } : null;
    if (!row) return null;
    try {
        return { origin: new URL(row.url).origin, publicKey: row.publicKey, pqPublicKey: row.pq };
    } catch (err) {
        logger.warn('mandate: a known node has no readable address', { node: nodeId, error: String(err) });
        return null;
    }
}

/**
 * Check a mandate another node signed: read its check address, then verify the signature here.
 *
 * WHOSE KEYS. The keys are the named node's own, never whatever the address's origin publishes: any
 * web server can publish keys under any node id. A mandate that names this node is answered from
 * this node's own book (a record this node did not sign is not genuine). A mandate that names a node
 * this node holds keys for (a federation peer or a genesis peer) is read from that node's own address,
 * the record and its standing both, and its seal must be made with the keys held for that node. A
 * mandate naming any other node answers genuine false and nodeKnown false: nothing ties the keys at
 * the address to the node it names.
 */
export async function checkRemoteMandate(deps: MandateDeps, url: string): Promise<RemoteCheck> {
    const bad = (): MandateError => new MandateError(400, 'INVALID_INPUT', 'A mandate\'s check address ends in /v1/mandates/<id>.');
    let at: URL;
    try { at = new URL(url); } catch { throw new MandateError(400, 'INVALID_INPUT', 'mandate is a mandate id of this server or the check address of a mandate.'); }
    const m = /^\/v1\/mandates\/([^/]+)\/?$/.exec(at.pathname);
    if (!m || (at.protocol !== 'https:' && at.protocol !== 'http:')) throw bad();
    let id: string;
    try { id = decodeURIComponent(m[1]); } catch { throw bad(); }
    let answer = await readOrFail(at.toString());
    let { att, body } = recordOf(answer, id);
    const claimed = typeof body.node === 'string' ? body.node : '';
    if (claimed === deps.config.nodeId) return ownMandate(deps, id, at, body);
    const known = await knownNode(deps, claimed);
    if (!known) {
        return { id, url: `${at.origin}${at.pathname}`, node: claimed, body, ...answeredOf(answer), genuine: false, nodeKnown: false };
    }
    // The record and its standing as the named node itself answers them, at its own address.
    let home = at;
    if (at.origin !== known.origin) {
        home = new URL(`${known.origin}${at.pathname}${at.search}`);
        answer = await readOrFail(home.toString());
        ({ att, body } = recordOf(answer, id));
    }
    const edKey = known.publicKey;
    // A pinned ML-DSA-65 key is the one; without a pin, the one the node publishes beside the Ed25519 key held for it.
    let pqKey = known.pqPublicKey ?? '';
    if (!pqKey) {
        const keys = await readOrFail(`${known.origin}/.well-known/aimeat`);
        const published = (Array.isArray(keys.public_keys) ? keys.public_keys : [])
            .map(k => k as { alg?: string; public_key?: string }).find(k => k.alg === ML_DSA_65)?.public_key ?? '';
        if (keys.public_key === edKey && keys.node_id === claimed) pqKey = published;
    }
    const hash = createHash('sha256').update(canonicalJson(body)).digest('hex');
    const message = attestMessage(id, hash);
    const seal = att.seal;
    let genuine = false;
    if (hash === att.payload_hash && seal && pqKey && seal.publicKey === edKey && seal.pq?.alg === ML_DSA_65 && seal.pq.publicKey === pqKey
        && body.node === claimed && body.agent.endsWith(`@${claimed}`)) {
        try {
            genuine = mlDsaVerify(pqKey, message, seal.pq.signature) && await verify(edKey, message, seal.signature);
        } catch (err) {
            logger.warn('mandate: a remote signature could not be verified', { url: known.origin, error: String(err) });
        }
    }
    return { id, url: `${home.origin}${home.pathname}`, node: claimed, body, ...answeredOf(answer), genuine, nodeKnown: true };
}

/**
 * A mandate that names this node, read at another address: this node's own book answers it. A record
 * this node does not hold is not genuine, whatever the address answered.
 */
async function ownMandate(deps: MandateDeps, id: string, at: URL, claimedBody: MandateBody): Promise<RemoteCheck> {
    let own: { body: MandateBody };
    try {
        own = await loadMandate(deps, id);
    } catch (err) {
        if (!(err instanceof MandateError)) throw err;
        return { id, url: `${at.origin}${at.pathname}`, node: deps.config.nodeId, body: claimedBody, state: 'withdrawn', genuine: false, nodeKnown: true, presentation: null };
    }
    const view = await checkMandate(deps, id, at.searchParams.get('p'));
    return {
        id, url: checkUrlOf(deps, id), node: deps.config.nodeId, body: own.body, state: view.state as MandateStanding,
        genuine: view.genuine === true, nodeKnown: true, presentation: view.presentation as RemoteCheck['presentation'],
    };
}
