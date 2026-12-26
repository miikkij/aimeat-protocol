/**
 * @file src/services/sso/ema/internal/assertion.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Validates an Identity Assertion JWT Authorization Grant (ID-JAG) presented to the MCP
 *   token endpoint, as the MCP Enterprise-Managed Authorization extension (revision 2026-07-28) and
 *   the documents it rests on require: draft-ietf-oauth-identity-assertion-authz-grant section 4.4.1
 *   (the profile pins revision 04; the stricter rules of revision 06 are kept where the two differ),
 *   RFC 7523 section 3, RFC 7521 section 5.2 and RFC 8725.
 *
 *   THE CHECKS, in the order they run. Each one that fails ends the validation; the caller answers
 *   `invalid_grant` for all of them without naming which.
 *     1. Shape: three segments, at most MAX_ASSERTION_CHARS.
 *     2. Header `alg` is one of ALLOWED_ALGS: asymmetric signatures only. `none` and every HMAC
 *        algorithm are not in the list, so a token "signed" with the public key as an HMAC secret is
 *        refused before any key is read (RFC 8725 3.1, 3.2).
 *     3. Header `typ` is `oauth-id-jag+jwt` (RFC 8725 3.11), so an ID token or an access token of
 *        the same issuer is not accepted as a grant.
 *     4. `iss` names an issuer a connection trusts (`findTrust`). The unverified `iss` selects the
 *        connection and its key address only; nothing is decided on it until the signature holds.
 *     5. Signature: a public key from the connection's JWKS whose type and curve fit `alg`, whose
 *        `kid` equals the header's when the header names one, whose `use` is absent or `sig`, whose
 *        `key_ops` is absent or holds `verify`, and whose own `alg`, when it declares one, equals the
 *        header's. Header key material (`jwk`, `jku`, `x5u`, `x5c`) is never used.
 *     6. `exp` present and not passed, `nbf` when present not ahead, `iat` present, not ahead and not
 *        older than MAX_AGE_SEC; each with CLOCK_SKEW_SEC. The lifetime `exp - iat` is at most
 *        MAX_LIFETIME_SEC.
 *     7. `aud` is this authorization server's issuer identifier: a string equal to it, or a list of
 *        exactly one element equal to it (4.4.1).
 *     8. `client_id` equals the client that authenticated on this request (4.4.1).
 *     9. `sub` and `jti` are present texts.
 *    10. `tenant`: equal to the connection's when the connection names one; an assertion carrying a
 *        `tenant` for a connection that names none is refused, because the issuer is then shared by
 *        several organisations and this connection trusts all of it (revision 06, 4.4.1).
 *    11. `cnf`: an assertion bound to a key needs a DPoP proof (9.8.1.2.2); this node takes none, so
 *        such an assertion is refused.
 *    12. `resource`, when present: every value names this node's MCP endpoint (`namesResource`).
 *
 *   NOT HERE: the single use of `jti`, the subject's account, the group map and the scopes. Those are
 *   services/sso/ema/grant.ts, after this file answered `ok`.
 * @structure ALLOWED_ALGS · ID_JAG_TYP · IdJagClaims · IdJagTrust · IdJagResult · verifyIdJag
 * @usage
 *   const r = await verifyIdJag({ assertion, audience: config.baseUrl, clientId, findTrust, keysFor, namesResource });
 *   if (!r.ok) return invalidGrant(r.reason);
 * @version-history
 *   v1.1.0 — 2026-12-15 — countIssuer: the per-issuer limit counts a statement only after its signature
 *     verified; admitIssuer before the key read only looks whether the limit has room (F-fbf30a75a0).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-tunnistuspalvelu-p-tt-mcp-p-syst).
 */
import { decodeJwt, decodeProtectedHeader, importJWK, jwtVerify, type JWTPayload } from 'jose';
import type { SsoConnectionRecord, SsoConnectionMcpAccess } from '../../../../storage/interface.js';
import type { IssuerKey } from './jwks.js';

/** The JWT type of an ID-JAG (draft-ietf-oauth-identity-assertion-authz-grant, section 3.1). */
export const ID_JAG_TYP = 'oauth-id-jag+jwt';

/** Asymmetric signature algorithms only; `none` and HS* are absent by construction. */
export const ALLOWED_ALGS = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA', 'Ed25519'] as const;
type Alg = typeof ALLOWED_ALGS[number];

export const MAX_ASSERTION_CHARS = 16_384;
const CLOCK_SKEW_SEC = 60;
/** An assertion issued longer ago than this is refused whatever its `exp` says. */
const MAX_AGE_SEC = 3600;
/** The longest lifetime (`exp - iat`) accepted. An ID-JAG is short-lived; the profile's example is five minutes. */
const MAX_LIFETIME_SEC = 3600;
const MAX_TEXT = 512;
/** The most keys one assertion is verified against, when its header names no key id. */
const MAX_KEY_TRIES = 8;

/** The connection and its MCP half an issuer belongs to. */
export interface IdJagTrust { connection: SsoConnectionRecord; access: SsoConnectionMcpAccess }

/** The claims of a validated ID-JAG, with the payload for the claims the grant reads by a configured name. */
export interface IdJagClaims {
  iss: string;
  sub: string;
  aud: string;
  clientId: string;
  jti: string;
  exp: number;
  iat: number;
  scope?: string;
  /** `sub_id` when it is the SAML NameID format (section 3.2.1); other formats are not read. */
  samlNameId?: { issuer: string; nameid: string };
  payload: JWTPayload;
}

export type IdJagResult =
  | { ok: true; claims: IdJagClaims; trust: IdJagTrust }
  /** `reason` is for this node's log; it is never sent to the client. `issuer` is set once a trusted issuer was named. */
  | { ok: false; reason: string; issuer?: string };

export interface VerifyIdJagInput {
  assertion: string;
  /** This authorization server's issuer identifier (RFC 8414): config.baseUrl. */
  audience: string;
  /** The client that authenticated on this request. */
  clientId: string;
  findTrust: (issuer: string) => Promise<IdJagTrust | null>;
  keysFor: (jwksUri: string, opts?: { refresh?: boolean }) => Promise<IssuerKey[]>;
  namesResource: (value: string) => boolean;
  /**
   * Called once a trusted issuer is named and before its keys are read: whether the issuer's limit
   * still has room. It only looks; nothing is counted here. False stops.
   */
  admitIssuer?: (issuer: string) => boolean;
  /**
   * Called once the signature verified against the issuer's own keys: counts this statement against
   * the per-issuer limit. A statement nobody signed never reaches it, so a caller who cannot sign for
   * the issuer cannot use up its limit (F-fbf30a75a0). False stops.
   */
  countIssuer?: (issuer: string) => boolean;
  now?: Date;
}

const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_TEXT;

/** Whether a published key can verify a signature made with `alg`. */
function keyFits(key: IssuerKey, alg: Alg, kid: string | undefined): boolean {
  if (kid !== undefined && key.kid !== kid) return false;
  if (key.use !== undefined && key.use !== 'sig') return false;
  if (key.key_ops !== undefined && !(Array.isArray(key.key_ops) && key.key_ops.includes('verify'))) return false;
  if (key.alg !== undefined && key.alg !== alg) return false;
  if (alg.startsWith('RS') || alg.startsWith('PS')) return key.kty === 'RSA';
  if (alg === 'ES256') return key.kty === 'EC' && key.crv === 'P-256';
  if (alg === 'ES384') return key.kty === 'EC' && key.crv === 'P-384';
  if (alg === 'ES512') return key.kty === 'EC' && key.crv === 'P-521';
  return key.kty === 'OKP' && key.crv === 'Ed25519';
}

/** The verified payload, or null when no fitting key verifies the assertion with every time and type check. */
async function verifiedPayload(
  assertion: string, alg: Alg, keys: IssuerKey[], issuer: string, now: Date,
): Promise<{ payload: JWTPayload } | { failure: string }> {
  let failure = 'no key of the issuer fits the assertion\'s algorithm and key id';
  for (const key of keys.slice(0, MAX_KEY_TRIES)) {
    try {
      const { payload } = await jwtVerify(assertion, await importJWK(key, alg), {
        algorithms: [alg],
        issuer,
        typ: ID_JAG_TYP,
        clockTolerance: CLOCK_SKEW_SEC,
        maxTokenAge: MAX_AGE_SEC,
        requiredClaims: ['iss', 'sub', 'aud', 'client_id', 'jti', 'exp', 'iat'],
        currentDate: now,
      });
      return { payload };
    } catch (err) {
      // The next key is tried: a key id may be shared during a rotation. The last reason is logged.
      failure = `verification failed: ${(err as { code?: string })?.code ?? (err as Error)?.name ?? 'error'}`;
    }
  }
  return { failure };
}

/** Validate an ID-JAG. Reads keys through `keysFor`; writes nothing. */
export async function verifyIdJag(input: VerifyIdJagInput): Promise<IdJagResult> {
  const { assertion, audience, clientId } = input;
  const now = input.now ?? new Date();
  // 1. Shape.
  if (assertion.length > MAX_ASSERTION_CHARS || assertion.split('.').length !== 3) return { ok: false, reason: 'not a compact JWS' };

  let header: ReturnType<typeof decodeProtectedHeader>;
  let unverified: JWTPayload;
  try {
    header = decodeProtectedHeader(assertion);
    unverified = decodeJwt(assertion);
  } catch {
    // The exception is the answer: the assertion is not a JWT.
    return { ok: false, reason: 'not a JWT' };
  }
  // 2. Algorithm.
  const alg = header.alg as Alg;
  if (typeof header.alg !== 'string' || !(ALLOWED_ALGS as readonly string[]).includes(header.alg)) {
    return { ok: false, reason: `algorithm not allowed: ${String(header.alg).slice(0, 20)}` };
  }
  // 3. Type. Compared as a media type: case-insensitive, with or without the `application/` prefix.
  const typ = typeof header.typ === 'string' ? header.typ.toLowerCase().replace(/^application\//, '') : '';
  if (typ !== ID_JAG_TYP) return { ok: false, reason: 'typ is not oauth-id-jag+jwt' };
  if (header.kid !== undefined && !text(header.kid)) return { ok: false, reason: 'kid is not a text' };

  // 4. Issuer.
  if (!text(unverified.iss)) return { ok: false, reason: 'no iss' };
  const trust = await input.findTrust(unverified.iss);
  if (!trust) return { ok: false, reason: 'issuer not trusted' };
  const issuer = trust.access.issuer;
  if (input.admitIssuer && !input.admitIssuer(issuer)) return { ok: false, reason: 'issuer rate limit', issuer };

  // 5 and 6. Signature, type and times, against the issuer's published keys. A key id the cached set
  // does not hold reads the set once more: the issuer may have rotated its keys.
  const kid = header.kid;
  let keys = (await input.keysFor(trust.access.jwksUri)).filter((k) => keyFits(k, alg, kid));
  if (keys.length === 0) keys = (await input.keysFor(trust.access.jwksUri, { refresh: true })).filter((k) => keyFits(k, alg, kid));
  const verified = await verifiedPayload(assertion, alg, keys, issuer, now);
  if ('failure' in verified) return { ok: false, reason: verified.failure, issuer };
  if (input.countIssuer && !input.countIssuer(issuer)) return { ok: false, reason: 'issuer rate limit', issuer };
  const p = verified.payload;

  const exp = p.exp as number;
  const iat = p.iat as number;
  if (typeof exp !== 'number' || typeof iat !== 'number' || exp - iat > MAX_LIFETIME_SEC) {
    return { ok: false, reason: 'lifetime longer than this server accepts', issuer };
  }
  // 7. Audience: this authorization server, alone.
  const aud = typeof p.aud === 'string' ? p.aud : Array.isArray(p.aud) && p.aud.length === 1 ? p.aud[0] : null;
  if (aud !== audience) return { ok: false, reason: 'aud is not this authorization server', issuer };
  // 8. Client continuity.
  if (p.client_id !== clientId) return { ok: false, reason: 'client_id is not the authenticated client', issuer };
  // 9. Subject and id.
  if (!text(p.sub) || !text(p.jti)) return { ok: false, reason: 'sub or jti missing', issuer };
  // 10. Tenant.
  if (trust.access.tenant !== undefined ? p.tenant !== trust.access.tenant : p.tenant !== undefined) {
    return { ok: false, reason: 'tenant does not match the connection', issuer };
  }
  // 11. A key-bound assertion needs a proof this endpoint does not take.
  if (p.cnf !== undefined) return { ok: false, reason: 'cnf present, no proof of possession supported', issuer };
  // 12. Resource.
  if (p.resource !== undefined) {
    const list = Array.isArray(p.resource) ? p.resource : [p.resource];
    if (list.length === 0 || !list.every((r) => typeof r === 'string' && r.length <= 2048 && input.namesResource(r))) {
      return { ok: false, reason: 'resource is not this MCP endpoint', issuer };
    }
  }
  if (p.scope !== undefined && (typeof p.scope !== 'string' || p.scope.length > 4096)) return { ok: false, reason: 'scope is not a text', issuer };

  const subId = p.sub_id as { format?: unknown; issuer?: unknown; nameid?: unknown } | undefined;
  const samlNameId = subId && typeof subId === 'object' && subId.format === 'saml-nameid' && text(subId.issuer) && text(subId.nameid)
    ? { issuer: subId.issuer, nameid: subId.nameid } : undefined;

  return {
    ok: true, trust,
    claims: {
      iss: issuer, sub: p.sub, aud: audience, clientId, jti: p.jti, exp, iat,
      ...(typeof p.scope === 'string' ? { scope: p.scope } : {}),
      ...(samlNameId ? { samlNameId } : {}),
      payload: p,
    },
  };
}
