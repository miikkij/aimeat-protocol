/**
 * @file src/services/dataspace/internal/credential-jwt.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A verifiable credential secured as a JWT, read and verified: the membership credential a
 *   participant shows (./presentation.ts) and the revocation list its issuer publishes (./status-list.ts)
 *   are both one. In VC-DM 1.1 the credential is the `vc` claim, in VC-DM 2.0 the claims are the
 *   credential; its issuer is a DID whose document (./did-resolve.ts) holds the signing key under
 *   `assertionMethod`.
 * @structure CREDENTIAL_ALGS · CredentialJwt · readCredentialJwt · typesOf · insideValidity · signedByIssuer
 * @usage const c = readCredentialJwt(jwt); if (c && insideValidity(c.vc) && await signedByIssuer(jwt, c, opts)) …
 * @version-history
 *   v1.0.0 — 2026-12-24 — Extracted from ./presentation.ts, for the revocation list (Jouni, 2026-12-24).
 */
import { decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import { resolveDid, pickKey, type FetchJson } from '../did-resolve.js';
import { logger } from '../../../utils/logger.js';

export const CREDENTIAL_ALGS = ['EdDSA', 'ES256', 'ES384', 'ES512', 'PS256', 'RS256'];

export interface CredentialJwt {
    vc: Record<string, unknown>;
    claims: Record<string, unknown>;
    kid?: string;
    /** The DID the credential names as its issuer; not proven until signedByIssuer. */
    issuer: string;
}

/** What the JWT says, unverified; null when it is no JWT or names no issuer. */
export function readCredentialJwt(jwt: string): CredentialJwt | null {
    let claims: Record<string, unknown>, header: { kid?: string };
    try { claims = decodeJwt(jwt) as Record<string, unknown>; header = decodeProtectedHeader(jwt) as { kid?: string }; } catch (err) {
        logger.debug('dataspace: a credential is not a JWT', { error: String(err) });
        return null;
    }
    const vc = (claims.vc as Record<string, unknown> | undefined) ?? claims;
    const issuerField = vc.issuer ?? claims.iss;
    const issuer = typeof issuerField === 'string' ? issuerField : (issuerField as { id?: string } | undefined)?.id;
    return issuer ? { vc, claims, ...(header.kid ? { kid: header.kid } : {}), issuer } : null;
}

export const typesOf = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : []);

/** Is now between the credential's validFrom and validUntil, with a minute of leeway? */
export function insideValidity(vc: Record<string, unknown>, now = Date.now()): boolean {
    const validFrom = typeof vc.validFrom === 'string' ? Date.parse(vc.validFrom) : NaN;
    const validUntil = typeof vc.validUntil === 'string' ? Date.parse(vc.validUntil) : NaN;
    if (Number.isFinite(validFrom) && validFrom > now + 60_000) return false;
    return !(Number.isFinite(validUntil) && validUntil < now - 60_000);
}

/** Does the JWT verify with its issuer's assertionMethod key, inside its nbf and exp? */
export async function signedByIssuer(jwt: string, c: CredentialJwt, opts: { fetchJson?: FetchJson; allowOrigins: string[] }): Promise<boolean> {
    const doc = await resolveDid(c.issuer, { ...(opts.fetchJson ? { fetchJson: opts.fetchJson } : {}), allowOrigins: opts.allowOrigins });
    if (!doc) return false;
    const key = await pickKey(doc, c.kid, 'assertionMethod');
    if (!key) return false;
    try { await jwtVerify(jwt, key.key, { algorithms: CREDENTIAL_ALGS, clockTolerance: 60 }); } catch (err) {
        logger.debug('dataspace: a credential signature does not verify', { issuer: c.issuer, error: String(err) });
        return false;
    }
    return true;
}
