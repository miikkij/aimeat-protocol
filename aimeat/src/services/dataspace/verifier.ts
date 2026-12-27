/**
 * @file src/services/dataspace/verifier.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who is calling a DSP endpoint (plan doc-mvwxcas3dom3, D8.5). DSP itself leaves the
 *   meaning of the Authorization header to the data space; this is the pluggable verifier, one method
 *   per entry of AIMEAT_DATASPACE_AUTH, asked in that order:
 *
 *     dcp     A Decentralized Claims Protocol 1.0 self-issued ID token, `Authorization: Bearer <JWT>`.
 *             The checks of DCP §4.3.3, in order: iss == sub; aud names this node's participant id;
 *             the sub DID resolves (did:web, ./did-resolve.ts) and its document's id is sub; the key
 *             named by the header's kid (or the only one) has the capabilityInvocation relationship and
 *             verifies the signature; nbf and exp with 60 s of leeway; the jti was not seen before.
 *             A token is taken for at most one hour after its iat, whatever its exp says, and its jti is
 *             kept that long among the node's spent assertions (services/request/assertion-spend.ts), where a
 *             restart and a second process see it. When the operator configured trusted issuers, the participant also shows a membership
 *             credential from one of them (./presentation.ts), fetched with the token's `token` claim.
 *     static  A shared token the operator gave one participant (AIMEAT_DATASPACE_STATIC_TOKENS), sent
 *             as `Bearer <token>` or as the bare header value (the TCK sends the value verbatim).
 *
 *   The answer is the participant's id and the method; nothing here sets req.auth: a participant is
 *   never a node session. A refusal names why, for the operator's log and the 401 body.
 * @structure Participant · ParticipantVerdict · verifyDspRequest · verifySelfIssuedToken · forgetSeenTokens
 * @usage const v = await verifyDspRequest(config, req.headers.authorization); if (!v.ok) refuse(v);
 * @version-history
 *   v1.3.0 — 2026-12-24 — The membership credential's revocation status, when the operator turned it on
 *     (./status-list.ts; Jouni, 2026-12-24).
 *   v1.2.0 — 2026-12-23 — Used token ids are kept in the storage, a token is taken for one hour at most, and
 *     a key id that is not text is refused (security review portion 48, F-74f9dbe1da, F-43ee9ec175,
 *     F-1a97ca03ae).
 *   v1.1.0 — 2026-12-23 — A trusted-issuer list with no readable issuer admits nobody and says why
 *     (security review portion 49, F-2c8241e70d).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D8.5).
 */
import { decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { spendAssertionIdentity } from '../request/assertion-spend.js';
import { authMethods, callbackOrigins, nodeParticipantId, staticParticipantFor, trustedIssuers, trustsNoReadableIssuer } from './settings.js';
import { resolveDid, pickKey, type FetchJson } from './did-resolve.js';
import { checkMembership } from './internal/presentation.js';
import type { FetchText } from './internal/status-list.js';

export interface Participant {
    id: string;
    method: 'dcp' | 'static';
    /** The data space whose issuer vouched for the participant, when issuers are configured. */
    dataspace?: string;
}

export type ParticipantVerdict = { ok: true; participant: Participant } | { ok: false; reason: string };

type Cfg = Parameters<typeof nodeParticipantId>[0] & Partial<Pick<AimeatConfig, 'dataspaceAuth' | 'dataspaceStaticTokens' | 'dataspaceTrustedIssuers' | 'dataspaceCheckRevocation' | 'dataspaceCallbackOrigins'>>;

/** What a verification uses: the fetches of a unit test, and the storage that keeps the used token ids. */
export interface VerifierDeps { fetchJson?: FetchJson; fetchText?: FetchText; storage?: Storage }

const LEEWAY_S = 60;
/**
 * The longest time this server takes one token, whatever its exp says: a participant makes a new token for
 * each message, and an id that was used must be kept as long as its token is taken.
 */
const MAX_TOKEN_LIFE_S = 3600;
/** The longest sub and jti: a longer one is no identifier. */
const MAX_ID_LENGTH = 512;

/** The most used ids kept without a storage; past it the ones used first are dropped. */
const SEEN_MAX = 10_000;
// process-local: only for a caller that passes no storage (a unit test, a script); the routes pass it, and there the used ids are in the node's store of spent assertions
const seen = new Map<string, number>();

/** Forget every jti kept without a storage (unit tests). */
export function forgetSeenTokens(): void { seen.clear(); }

/** Is this the first use of the token? `untilS`: until when the id is kept. */
async function firstUse(storage: Storage | undefined, sub: string, audience: string, jti: string, untilS: number): Promise<boolean> {
    if (storage) return (await spendAssertionIdentity(storage, { issuer: sub, audience, jti }, untilS)).ok;
    const key = JSON.stringify([sub, jti]);
    if ((seen.get(key) ?? 0) > Date.now()) return false;
    seen.delete(key);
    while (seen.size >= SEEN_MAX) seen.delete(seen.keys().next().value as string);
    seen.set(key, untilS * 1000);
    return true;
}

/** Until when (epoch seconds, without the leeway) this server takes the token, or why it does not. */
function usableUntil(claims: Record<string, unknown>): { untilS: number } | { reason: string } {
    const now = Date.now() / 1000;
    const exp = claims.exp as number;
    // Expired by its own exp: the signature check refuses it with its own reason.
    if (exp + LEEWAY_S <= now) return { untilS: exp };
    if (claims.iat === undefined) {
        return exp - now <= MAX_TOKEN_LIFE_S + LEEWAY_S ? { untilS: exp } : { reason: 'The token has no iat and an exp more than one hour away. Send a token with iat, or a shorter one.' };
    }
    if (typeof claims.iat !== 'number' || claims.iat > now + LEEWAY_S) return { reason: 'The token\'s iat is not a time in the past.' };
    const untilS = Math.min(exp, claims.iat + MAX_TOKEN_LIFE_S);
    return untilS + LEEWAY_S > now ? { untilS } : { reason: 'This server takes a token for one hour after its iat. Send a new one.' };
}

const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** Verify a DCP self-issued ID token addressed to this node. */
export async function verifySelfIssuedToken(config: Cfg, token: string, deps: VerifierDeps = {}): Promise<ParticipantVerdict> {
    let header: { kid?: unknown; alg?: string };
    let claims: Record<string, unknown>;
    try {
        header = decodeProtectedHeader(token) as { kid?: unknown; alg?: string };
        claims = decodeJwt(token) as Record<string, unknown>;
    } catch (err) {
        return { ok: false, reason: `The token is not a JWT: ${(err as Error).message}` };
    }
    const iss = claims.iss, sub = claims.sub;
    if (typeof iss !== 'string' || typeof sub !== 'string' || iss !== sub) return { ok: false, reason: 'A self-issued token has iss equal to sub.' };
    if (!sub.startsWith('did:') || sub.length > MAX_ID_LENGTH) return { ok: false, reason: 'The token\'s sub is not a DID this server can read.' };
    if (header.kid !== undefined && typeof header.kid !== 'string') return { ok: false, reason: 'The token\'s kid is not a key id.' };
    const own = nodeParticipantId(config);
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(own)) return { ok: false, reason: `The token is addressed to ${String(claims.aud)}, not to this server (${own}).` };
    if (typeof claims.jti !== 'string' || !claims.jti) return { ok: false, reason: 'The token has no jti.' };
    if (claims.jti.length > MAX_ID_LENGTH) return { ok: false, reason: `The token's jti is longer than ${MAX_ID_LENGTH} characters.` };
    if (typeof claims.exp !== 'number') return { ok: false, reason: 'The token has no exp.' };
    const usable = usableUntil(claims);
    if ('reason' in usable) return { ok: false, reason: usable.reason };

    const allowOrigins = callbackOrigins(config);
    const doc = await resolveDid(sub, { ...(deps.fetchJson ? { fetchJson: deps.fetchJson } : {}), allowOrigins });
    if (!doc) return { ok: false, reason: `The DID ${sub} does not resolve to a document whose id is that DID.` };
    const key = await pickKey(doc, header.kid, 'capabilityInvocation');
    if (!key) return { ok: false, reason: 'The DID document has no key for this token with the capabilityInvocation relationship.' };
    try {
        await jwtVerify(token, key.key, { issuer: sub, subject: sub, audience: own, clockTolerance: LEEWAY_S, algorithms: ['EdDSA', 'ES256', 'ES384', 'ES512', 'PS256', 'RS256'] });
    } catch (err) {
        return { ok: false, reason: `The token does not verify: ${(err as Error).message}` };
    }
    // After the signature, so only the holder of the key uses up one of its own ids.
    if (!await firstUse(deps.storage, sub, own, claims.jti, Math.ceil(usable.untilS) + LEEWAY_S)) return { ok: false, reason: 'This token was used before (jti).' };

    // An unreadable list is not an empty one: the operator asked for a credential, and none can be checked.
    if (trustsNoReadableIssuer(config)) return { ok: false, reason: 'This server asks for a membership credential, and its list of trusted issuers (AIMEAT_DATASPACE_TRUSTED_ISSUERS) holds no issuer it can read, so it admits no participant. Ask its operator to correct the list.' };
    const issuers = trustedIssuers(config);
    if (!issuers.size) return { ok: true, participant: { id: sub, method: 'dcp' } };
    const accessToken = typeof claims.token === 'string' ? claims.token : '';
    if (!accessToken) return { ok: false, reason: 'This server asks for a membership credential: send a self-issued token whose `token` claim lets it query your credential service.' };
    const member = await checkMembership(config, { holder: sub, holderDoc: doc, accessToken, issuers, ...(deps.fetchJson ? { fetchJson: deps.fetchJson } : {}), ...(deps.fetchText ? { fetchText: deps.fetchText } : {}) });
    if (!member.ok) return { ok: false, reason: member.reason };
    return { ok: true, participant: { id: sub, method: 'dcp', dataspace: member.dataspace } };
}

/** The participant of one DSP request, from its Authorization header. */
export async function verifyDspRequest(config: Cfg, authorization: string | string[] | undefined, deps: VerifierDeps = {}): Promise<ParticipantVerdict> {
    const raw = (Array.isArray(authorization) ? authorization[0] : authorization)?.trim() ?? '';
    if (!raw) return { ok: false, reason: 'A DSP request carries an Authorization header.' };
    const value = /^bearer\s+/i.test(raw) ? raw.replace(/^bearer\s+/i, '').trim() : raw;
    const reasons: string[] = [];
    for (const method of authMethods(config)) {
        if (method === 'dcp' && JWT_SHAPE.test(value)) {
            const v = await verifySelfIssuedToken(config, value, deps);
            if (v.ok) return v;
            reasons.push(v.reason);
        }
        if (method === 'static') {
            const id = staticParticipantFor(config, value);
            if (id) return { ok: true, participant: { id, method: 'static' } };
            reasons.push('The token is not one of the static tokens of this server.');
        }
    }
    return { ok: false, reason: reasons[0] ?? 'This server takes no credential of that kind.' };
}
