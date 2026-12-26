/**
 * @file src/services/mandate/internal/presentation-token.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The presentation of a mandate: a token of purpose `mandate` (auth/node-signer.ts)
 *   that says "the agent this mandate names attached it to a call for this audience, at this time".
 *   The node mints one only inside that agent's own authenticated call (present.ts), so a mandate's
 *   address copied by another party carries no presentation of its own. It travels in the check
 *   address as `?p=`, and only this node reads it: the purpose key is the node's own.
 *
 *   IT GRANTS NOTHING. No route accepts it as a credential; the check address reads it to say who
 *   presented and to whom, and that is its only reader.
 * @structure Presentation · mintPresentation · readPresentation
 * @usage const token = await mintPresentation(id, agentGaii, audience, validUntil);
 * @version-history
 *   v1.0.1 — 2026-12-15 — readPresentation answers the presentation's id (jti), so a check counts one
 *     presentation once an hour, however often its address is read.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 4).
 */
import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { signFor, verifyFor } from '../../../auth/node-signer.js';
import { getNodeCryptoKeys } from '../../../auth/jwt.js';
import { logger } from '../../../utils/logger.js';

export interface Presentation {
    /** The mandate's id. */
    mid: string;
    /** The agent that presented it: the agent the mandate names. */
    agent: string;
    /** Whom it was presented to: an identity, or the host of an outside server. */
    audience: string;
    /** When, ISO. */
    at: string;
    /** The presentation's own id: a check counts one presentation once in a while (check.ts). */
    jti: string;
}

/** A presentation that ends when the mandate does: after that the check address answers "expired" without it. */
export async function mintPresentation(mid: string, agent: string, audience: string, validUntil: string): Promise<string> {
    const { privateKey } = getNodeCryptoKeys();
    const jwt = new SignJWT({ typ: 'mandate', mid, to: audience })
        .setSubject(agent)
        .setJti(randomUUID())
        .setIssuedAt()
        .setExpirationTime(Math.floor(Date.parse(validUntil) / 1000));
    return signFor('mandate', jwt, privateKey);
}

/** The presentation a token carries, or null for anything that is not this node's valid mandate presentation. */
export async function readPresentation(token: string): Promise<Presentation | null> {
    if (typeof token !== 'string' || token.length < 20 || token.length > 4000) return null;
    try {
        const { payload } = await verifyFor('mandate', token, getNodeCryptoKeys(), {});
        if (payload.typ !== 'mandate' || typeof payload.mid !== 'string' || typeof payload.sub !== 'string' || typeof payload.to !== 'string') return null;
        // A token without its own id is counted under its signature, which is as unique.
        const jti = typeof payload.jti === 'string' && payload.jti ? payload.jti : token.slice(token.lastIndexOf('.') + 1, token.lastIndexOf('.') + 41);
        return { mid: payload.mid, agent: payload.sub, audience: payload.to, at: new Date((payload.iat ?? 0) * 1000).toISOString(), jti };
    } catch (err) {
        // A token that does not verify (forged, expired, signed for another purpose) is the answer "no presentation".
        logger.debug('mandate: a presentation token did not verify', { error: String(err) });
        return null;
    }
}
