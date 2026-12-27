/**
 * @file src/services/dataspace/internal/presentation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The membership credential a participant shows when the operator configured trusted
 *   issuers (plan doc-mvwxcas3dom3, D8.5; DCP 1.0 Verifiable Presentation Protocol, profiles
 *   vc20-bssl/jwt and vc11-sl2021/jwt). Asked only then: with no trusted issuers, a participant that
 *   proves its DID is enough (./verifier.ts).
 *
 *   THE QUERY. The participant's DID document names its Credential Service (`CredentialService`). This
 *   node posts a PresentationQueryMessage for `MembershipCredential` to `<endpoint>/presentations/query`
 *   with its own self-issued token (./identity.ts) whose `token` claim is the access token the
 *   participant sent, as DCP §5.4 has it.
 *
 *   THE CHECKS. Each presentation is a JWT (a VP JWT of VC-DM 1.1, or a VC-DM 2.0 presentation with
 *   EnvelopedVerifiableCredential entries): signed by the holder's key with the `authentication`
 *   relationship. Each credential is a JWT signed by its issuer's key with the `assertionMethod`
 *   relationship, issued by a DID the operator trusts for some data space, of type MembershipCredential,
 *   about the holder, and inside its validity. The first credential that passes names the data space.
 *   ITS REVOCATION STATUS is read from the issuer's list when the operator turned that on
 *   (AIMEAT_DATASPACE_CHECK_REVOCATION, ./status-list.ts). Off, the default: a revoked membership passes
 *   until its validity ends; the operator removes an issuer to end every one of it.
 * @structure checkMembership · MembershipVerdict · credentialJwtsOf
 * @usage const m = await checkMembership(config, { holder, holderDoc, accessToken, issuers });
 * @version-history
 *   2026-12-27 — An address loses its trailing slashes in one pass (CodeQL js/polynomial-redos).
 *   v1.1.0 — 2026-12-24 — The revocation status, when the operator turned it on (Jouni, 2026-12-24); the
 *     reading of a credential JWT moved to ./credential-jwt.ts.
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D8.5).
 */
import { stripTrailingSlashes } from '../../../utils/url-validator.js';
import { decodeProtectedHeader, jwtVerify } from 'jose';
import { pickKey, serviceEndpoint, defaultFetchJson, type DidDocumentLike, type FetchJson } from '../did-resolve.js';
import { CREDENTIAL_ALGS, insideValidity, readCredentialJwt, signedByIssuer, typesOf } from './credential-jwt.js';
import { checkStatus, type FetchText } from './status-list.js';
import { signSelfIssuedToken } from '../identity.js';
import { callbackOrigins, nodeParticipantId } from '../settings.js';
import { logger } from '../../../utils/logger.js';

export type MembershipVerdict = { ok: true; dataspace: string } | { ok: false; reason: string };

const DCP_CONTEXT = 'https://w3id.org/dspace-dcp/v1.0/dcp.jsonld';

/** The credential JWTs inside one verified presentation payload, in either VC data model. */
export function credentialJwtsOf(vp: Record<string, unknown>): string[] {
    const holder = (vp.vp as Record<string, unknown> | undefined) ?? vp;
    const list = holder.verifiableCredential;
    const items = Array.isArray(list) ? list : list ? [list] : [];
    const out: string[] = [];
    for (const it of items) {
        if (typeof it === 'string') out.push(it);
        else if (it && typeof it === 'object') {
            const id = (it as Record<string, unknown>).id;
            const m = typeof id === 'string' ? /^data:application\/vc\+jwt,(.+)$/.exec(id) : null;
            if (m) out.push(m[1]!);
        }
    }
    return out;
}

/**
 * One credential JWT: the data space if it is a valid membership of `holder`, null when it is none, and
 * the reason when it is one that its issuer revoked or whose status cannot be read.
 */
async function membershipOf(
    jwt: string, holder: string, issuers: Map<string, string[]>,
    opts: { fetchJson?: FetchJson; fetchText?: FetchText; allowOrigins: string[]; checkRevocation: boolean },
): Promise<{ dataspace: string } | { refused: string } | null> {
    const c = readCredentialJwt(jwt);
    if (!c) return null;
    const { vc, claims, issuer } = c;
    const space = [...issuers].find(([, list]) => list.includes(issuer));
    if (!space) return null;
    if (!typesOf(vc.type).includes('MembershipCredential')) return null;
    const subjects = Array.isArray(vc.credentialSubject) ? vc.credentialSubject : [vc.credentialSubject];
    if (!subjects.some(s => (s as { id?: string } | undefined)?.id === holder) && claims.sub !== holder) return null;
    if (!insideValidity(vc)) return null;
    if (!await signedByIssuer(jwt, c, opts)) return null;
    // Last: only a credential a trusted issuer signed makes this node read an address the credential names.
    if (opts.checkRevocation) {
        const status = await checkStatus(vc, { issuer, trusted: space[1], ...opts });
        if (!status.ok) return { refused: status.reason };
    }
    return { dataspace: space[0] };
}

/** Query the holder's Credential Service and check its membership credentials. */
export async function checkMembership(
    config: Parameters<typeof nodeParticipantId>[0] & { dataspaceCallbackOrigins?: string; dataspaceCheckRevocation?: boolean },
    input: { holder: string; holderDoc: DidDocumentLike; accessToken: string; issuers: Map<string, string[]>; fetchJson?: FetchJson; fetchText?: FetchText },
): Promise<MembershipVerdict> {
    const allowOrigins = callbackOrigins(config);
    const endpoint = serviceEndpoint(input.holderDoc, 'CredentialService');
    if (!endpoint) return { ok: false, reason: 'Your DID document names no CredentialService, so this server cannot ask for your membership credential.' };
    const fetchJson = input.fetchJson ?? defaultFetchJson(allowOrigins);
    const bearer = await signSelfIssuedToken(config, input.holder, { token: input.accessToken });
    let res: { status: number; json: unknown };
    try {
        res = await fetchJson(`${stripTrailingSlashes(endpoint)}/presentations/query`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
            body: JSON.stringify({ '@context': [DCP_CONTEXT], type: 'PresentationQueryMessage', scope: ['org.eclipse.dspace.dcp.vc.type:MembershipCredential'] }),
        });
    } catch (err) {
        return { ok: false, reason: `Your credential service did not answer: ${(err as Error).message}` };
    }
    const presentations = (res.json as { presentation?: unknown } | null)?.presentation;
    if (res.status !== 200 || !Array.isArray(presentations)) return { ok: false, reason: `Your credential service answered ${res.status} without presentations.` };
    let refused: string | undefined;
    for (const p of presentations) {
        if (typeof p !== 'string') continue;
        let header: { kid?: string };
        try { header = decodeProtectedHeader(p) as { kid?: string }; } catch (err) {
            logger.debug('dataspace: a presentation is not a JWT; the next one is read', { holder: input.holder, error: String(err) });
            continue;
        }
        const key = await pickKey(input.holderDoc, header.kid, 'authentication');
        if (!key) continue;
        let payload: Record<string, unknown>;
        try { payload = (await jwtVerify(p, key.key, { algorithms: CREDENTIAL_ALGS, clockTolerance: 60 })).payload as Record<string, unknown>; } catch (err) {
            logger.debug('dataspace: a presentation does not verify; the next one is read', { holder: input.holder, error: String(err) });
            continue;
        }
        for (const vc of credentialJwtsOf(payload)) {
            const got = await membershipOf(vc, input.holder, input.issuers, {
                ...(input.fetchJson ? { fetchJson: input.fetchJson } : {}), ...(input.fetchText ? { fetchText: input.fetchText } : {}),
                allowOrigins, checkRevocation: config.dataspaceCheckRevocation === true,
            });
            if (got && 'dataspace' in got) return { ok: true, dataspace: got.dataspace };
            // Another credential may still be good; the reason is told when none is.
            if (got) refused ??= got.refused;
        }
    }
    return { ok: false, reason: refused ?? 'None of your credentials is a valid membership credential from an issuer this server trusts.' };
}
