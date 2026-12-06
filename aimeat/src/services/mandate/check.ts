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
 *   a check that carries a valid presentation counts as one check of that presentation.
 * @structure checkMandate · checkRemoteMandate · RemoteCheck
 * @usage const view = await checkMandate({ storage, config }, id, req.query.p);
 * @version-history
 *   v1.0.1 — 2026-12-06 — The remote check's answer is read under its ceiling (readBodyCapped); it was read whole first.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 4).
 */
import { createHash } from 'node:crypto';
import { getAttestation, verifyAttestation, attestMessage, canonicalJson, type AttestationRecord } from '../attestation.js';
import { CommerceError } from '../../commerce/errors.js';
import { verify } from '../../auth/keypair.js';
import { ML_DSA_65, mlDsaVerify } from '../../auth/node-pq-key.js';
import { safeFetch } from '../../utils/url-validator.js';
import { readBodyCapped } from '../../utils/read-capped.js';
import { logger } from '../../utils/logger.js';
import { readBook, updateBook, standingOf } from './book.js';
import { readPresentation, type Presentation } from './presentation-token.js';
import {
    MANDATE_KIND, MANDATE_TYPE, MandateError, checkUrlOf,
    type MandateBody, type MandateDeps, type MandateStanding,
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

/** Where a signed mandate stands now, from the owner's book and the agent record. */
export async function standingNow(deps: MandateDeps, id: string, body: MandateBody): Promise<{ state: MandateStanding; missing: string[]; withdrawnAt: string | null }> {
    const [book, agent] = await Promise.all([readBook(deps.storage, body.issuer), deps.storage.getAgent(body.agent)]);
    const entry = book.mandates.find(m => m.id === id);
    const now = Date.now();
    if (!entry) {
        // The book has no entry: it left the book after its end, or the record is gone. Without the
        // entry the node cannot say a withdrawal did not happen, so it never answers in force.
        return { state: Date.parse(body.valid_until) <= now ? 'expired' : 'withdrawn', missing: [], withdrawnAt: null };
    }
    const standing = standingOf(entry, agent ?? null, now);
    return { ...standing, withdrawnAt: entry.withdrawnAt ?? null };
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
        if (ok) {
            const at = new Date().toISOString();
            await updateBook(deps.storage, body.issuer, (b) => {
                if (!b.mandates.some(m => m.id === id)) return null;
                return { ...b, mandates: b.mandates.map(m => (m.id === id ? { ...m, checked: m.checked + 1, lastCheckedAt: at } : m)) };
            }).catch((err: unknown) => { logger.warn('mandate: a check could not be counted', { id, error: String(err) }); });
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

/**
 * Check a mandate another node signed: read its check address, then verify the signature here
 * against the keys that node publishes. The standing is the signing node's own answer.
 */
export async function checkRemoteMandate(url: string): Promise<RemoteCheck> {
    let at: URL;
    try { at = new URL(url); } catch { throw new MandateError(400, 'INVALID_INPUT', 'mandate is a mandate id of this server or the check address of a mandate.'); }
    const m = /^\/v1\/mandates\/([^/]+)\/?$/.exec(at.pathname);
    if (!m || (at.protocol !== 'https:' && at.protocol !== 'http:')) throw new MandateError(400, 'INVALID_INPUT', 'A mandate\'s check address ends in /v1/mandates/<id>.');
    const id = decodeURIComponent(m[1]);
    let answer: Record<string, unknown>;
    let keys: Record<string, unknown>;
    try {
        [answer, keys] = await Promise.all([readJson(at.toString()), readJson(`${at.origin}/.well-known/aimeat`)]);
    } catch (err) {
        if (err instanceof MandateError) throw err;
        throw new MandateError(502, 'CHECK_FAILED', `The check address could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
    const att = (answer.attestation ?? {}) as { id?: string; kind?: string; payload?: unknown; payload_hash?: string; seal?: AttestationRecord['seal'] };
    const body = att.payload as MandateBody | undefined;
    if (!body || body.type !== MANDATE_TYPE || att.kind !== MANDATE_KIND || att.id !== id || typeof body.agent !== 'string') {
        throw new MandateError(502, 'CHECK_FAILED', 'The check address did not answer a mandate record.');
    }
    const nodeId = typeof keys.node_id === 'string' ? keys.node_id : '';
    const edKey = typeof keys.public_key === 'string' ? keys.public_key : '';
    const pqKey = (Array.isArray(keys.public_keys) ? keys.public_keys : [])
        .map(k => k as { alg?: string; public_key?: string }).find(k => k.alg === ML_DSA_65)?.public_key ?? '';
    const hash = createHash('sha256').update(canonicalJson(body)).digest('hex');
    const message = attestMessage(id, hash);
    const seal = att.seal;
    let genuine = false;
    if (hash === att.payload_hash && seal && edKey && seal.publicKey === edKey && seal.pq?.alg === ML_DSA_65 && seal.pq.publicKey === pqKey
        && body.node === nodeId && body.agent.endsWith(`@${nodeId}`)) {
        try {
            genuine = mlDsaVerify(pqKey, message, seal.pq.signature) && await verify(edKey, message, seal.signature);
        } catch (err) {
            logger.warn('mandate: a remote signature could not be verified', { url: at.origin, error: String(err) });
        }
    }
    const state = STATES.includes(answer.state as MandateStanding) ? answer.state as MandateStanding : 'withdrawn';
    const p = answer.presentation as RemoteCheck['presentation'] | undefined;
    return {
        id, url: `${at.origin}${at.pathname}`, node: nodeId || body.node, body, state, genuine,
        presentation: p && typeof p === 'object' ? { valid: p.valid === true, agent: p.agent, audience: p.audience, presented_at: p.presented_at } : null,
    };
}
