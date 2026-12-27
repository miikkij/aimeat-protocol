/**
 * @file src/auth/node-signer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node signs each kind of token with a key of that kind's own, derived from the node
 *   key, and names the key in the token's header (`kid`). A token signed for one purpose does not
 *   verify as another purpose, whatever its claims say.
 *
 *   WHY. One Ed25519 node key signed the session JWT and thirteen other token kinds, told apart only
 *   by a `typ` claim and the denylist of purpose claims in auth/jwt.ts. The S-1 finding of 2026-10-09
 *   (a purpose token accepted as a session) was that design, and a new token kind had to remember to
 *   join the denylist (codebase analysis 2026-11-03, security-architecture finding 10).
 *
 *   THE KEYS SIGN WITH HMAC-SHA-512 (HS512). For each purpose, HKDF-SHA512 over the node key's
 *   32-byte Ed25519 seed, with the salt `aimeat-node-signer-v2` and the purpose as label, gives that
 *   purpose's 512-bit HMAC key (RFC 7518 3.2 asks for a key at least as long as the hash). The kid is
 *   `<purpose>.h.<8 base64url characters of HMAC-SHA-512(key, "aimeat token key id")>`, so a kid
 *   says which node key it came from and reveals nothing of the key. The keys are derived once per
 *   node key and kept in this process; every process of a node derives the same ones.
 *
 *   WHY HMAC (decision of 2026-12-03, "The node's own tokens are signed with HMAC-SHA-512, not with
 *   ML-DSA"). Only this node verifies these tokens, so they need no public key. A quantum computer
 *   that breaks Ed25519 cannot forge an HMAC-SHA-512, and the token stays as small as before; a
 *   hybrid Ed25519 + ML-DSA-65 signature would add about 4.4 KB, more than a cookie holds.
 *
 *   A TOKEN FROM BEFORE, two kinds, each verified with the key that signed it until its own expiry.
 *   From 2026-11-04 to the HMAC change a token was signed with an Ed25519 key of its purpose, derived
 *   the same way with the salt `aimeat-node-signer-v1` and named `<purpose>.<8 characters>`; those
 *   keys are still derived, for verifying only. Before 2026-11-04 a token carried no kid and was signed
 *   with the node key itself; verify() reads such a token, and any token whose kid is not one of this
 *   node key's purpose keys, with the node key, exactly as before
 *   (test/unit/legacy-keys-still-open.test.ts). The checks each service makes after the signature
 *   (`typ`, the purpose claims of auth/jwt.ts) stay for those tokens. The algorithm each path accepts
 *   follows its key (HS512 for an HMAC kid, EdDSA otherwise), so a caller does not choose it.
 *
 *   THE NO-KID PATH ENDS ON 2027-02-03 (decision of 2026-12-03, "Tokens without a key id are refused
 *   from 2027-02-03"). It verifies with the node's published Ed25519 key, so a forger who can break
 *   Ed25519 could mint a token there, with any claims and any expiry. On the default lifetimes the
 *   last real such token (an agent token of 90 days, issued before 2026-11-04) has expired by
 *   2027-02-02, so from LEGACY_NODE_KEY_TOKENS_UNTIL a token with no kid is refused before its
 *   signature is read (LegacyNodeKeyTokenError). The v1 purpose keys' public halves are never
 *   published, so they give such a forger nothing to start from, and they keep verifying.
 *
 *   WHAT IS NOT HERE. Tokens that someone outside the node verifies with the node's published key keep
 *   the node key: a verifiable credential (services/credentials/vc-issuer.ts), the dataspace identity token
 *   (services/dataspace/identity.ts) and its published JWK (routes/dsp/index.ts), and the signed agent
 *   card (routes/agents-v2/card.ts). A derived key would not verify there. Federation messages are
 *   signed with the node key through auth/keypair.ts, for the same reason.
 * @structure TokenPurpose · TOKEN_PURPOSES · TokenPurposeError · LEGACY_NODE_KEY_TOKENS_UNTIL ·
 *   LegacyNodeKeyTokenError · derive / derivedFor (the keys of one
 *   node key) · signFor(purpose, jwt, privateKey) · kidOf(token) · verifyFor(purpose, token, keys, options) ·
 *   nodeMac(label, data, privateKey)
 * @usage
 *   const token = await signFor('download', new SignJWT(claims).setSubject(sub).setExpirationTime('1h'), privateKey);
 *   const { payload } = await verifyFor('download', token, { privateKey, publicKey }, {});
 * @version-history
 *   2026-12-24 — The key pair for the address of a shared folder's file.
 *   2026-12-16 — nodeMac(): a keyed digest only this node computes, for a token claim that must name a
 *     secret without revealing it: an app grant names the access code it was minted under (security
 *     review portion 23, F-a87dd6fd14).
 *   v2.1.0 — 2026-12-03 — From LEGACY_NODE_KEY_TOKENS_UNTIL (2027-02-03) a token with no kid is
 *     refused with LegacyNodeKeyTokenError (decision of 2026-12-03).
 *   v2.0.0 — 2026-12-03 — New tokens are signed with HMAC-SHA-512 purpose keys; the Ed25519 purpose
 *     keys verify what they signed until it expires. verifyFor sets the accepted algorithm from the
 *     key and no longer takes `algorithms` from the caller (post-quantum decision of 2026-12-03).
 *   v1.0.0 — 2026-11-04 — Initial (codebase analysis 2026-11-03, item B9).
 */
import { createHash, createHmac, hkdfSync } from 'node:crypto';
import { decodeProtectedHeader, jwtVerify, type JWTVerifyOptions, type JWTVerifyResult, type SignJWT } from 'jose';
import * as ed from '@noble/ed25519';
import { logger } from '../utils/logger.js';

/** The token kinds the node signs and verifies itself, each with a key of its own. */
export const TOKEN_PURPOSES = [
  'session', 'download', 'upload', 'share', 'draft-preview', 'frame-grant', 'confirm', 'party',
  'pageframe', 'dbpreview', 'app-access', 'app-shot', 'page-access', 'external-login-pending',
  // A mandate presentation (services/mandate/presentation.ts): the named agent attached its mandate
  // to one call, for one audience. It proves that to the check address and grants nothing.
  'mandate',
  // The address of a file in a folder shared from a home computer (services/folder-share/transfer.ts).
  'shared-file',
] as const;

export type TokenPurpose = typeof TOKEN_PURPOSES[number];

/**
 * A token this node signed for another purpose than the one asked. Each service answers it with the
 * refusal it gives a token of another kind, so the caller sees the same answer as before.
 */
export class TokenPurposeError extends Error {
  constructor(readonly signedFor: TokenPurpose, readonly wanted: TokenPurpose) {
    super(`The token was signed for ${signedFor}, not for ${wanted}.`);
    this.name = 'TokenPurposeError';
  }
}

/** From this moment a token with no kid (signed with the node key before 2026-11-04) is refused. */
export const LEGACY_NODE_KEY_TOKENS_UNTIL = Date.parse('2027-02-03T00:00:00.000Z');

/**
 * A token with no kid, read on or after LEGACY_NODE_KEY_TOKENS_UNTIL. Its message says "expired", so
 * a service that maps an expired token to its own answer gives that answer, as it would have for the
 * token's own expiry.
 */
export class LegacyNodeKeyTokenError extends Error {
  constructor() {
    super('This token was signed with the node key before 2026-11-04, which this node no longer accepts from 2027-02-03: it has expired. Sign in again for a new one.');
    this.name = 'LegacyNodeKeyTokenError';
  }
}

/** A purpose key: an HMAC key signs and verifies; a v1 Ed25519 key only verifies what it signed before. */
interface PurposeKey { purpose: TokenPurpose; kid: string; alg: 'HS512' | 'EdDSA'; signKey?: CryptoKey; verifyKey: CryptoKey }
interface Derived { byPurpose: Map<TokenPurpose, PurposeKey>; byKid: Map<string, PurposeKey> }

const SALT_V1 = 'aimeat-node-signer-v1';
const SALT_V2 = 'aimeat-node-signer-v2';

/**
 * The purpose keys of each node key, by the node key's private CryptoKey. Derived on first use and
 * kept for the life of that key object; another process derives the same keys from the same node key.
 */
const derivedOf = new WeakMap<CryptoKey, Promise<Derived | null>>();

async function derive(nodePrivateKey: CryptoKey): Promise<Derived | null> {
  let seed: Buffer;
  try {
    const jwk = await crypto.subtle.exportKey('jwk', nodePrivateKey);
    if (!jwk.d) return null;
    seed = Buffer.from(jwk.d, 'base64url');
  } catch {
    // A key that cannot be exported has no purpose keys: such a node signs nothing new, and verify()
    // reads every token with the node key, as before this module existed.
    // eslint-disable-next-line aimeat/no-silent-catch -- null is the answer: no derived keys for this key object
    return null;
  }
  const byPurpose = new Map<TokenPurpose, PurposeKey>();
  const byKid = new Map<string, PurposeKey>();
  for (const purpose of TOKEN_PURPOSES) {
    const label = `aimeat token purpose: ${purpose}`;
    // The HMAC key this purpose signs with now.
    const h = Buffer.from(hkdfSync('sha512', seed, SALT_V2, label, 64));
    const hKid = `${purpose}.h.${createHmac('sha512', h).update('aimeat token key id').digest('base64url').slice(0, 8)}`;
    const hmacKey = await crypto.subtle.importKey('raw', h, { name: 'HMAC', hash: 'SHA-512' }, false, ['sign', 'verify']);
    const current: PurposeKey = { purpose, kid: hKid, alg: 'HS512', signKey: hmacKey, verifyKey: hmacKey };
    byPurpose.set(purpose, current);
    byKid.set(hKid, current);
    // The v1 Ed25519 key of this purpose: verifies the tokens it signed from 2026-11-04 until they expire.
    const d = Buffer.from(hkdfSync('sha256', seed, SALT_V1, label, 32));
    const x = Buffer.from(await ed.getPublicKeyAsync(d));
    const kid = `${purpose}.${createHash('sha256').update(x).digest('base64url').slice(0, 8)}`;
    const publicKey = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: x.toString('base64url') }, { name: 'Ed25519' }, false, ['verify']);
    byKid.set(kid, { purpose, kid, alg: 'EdDSA', verifyKey: publicKey });
  }
  return { byPurpose, byKid };
}

function derivedFor(nodePrivateKey: CryptoKey): Promise<Derived | null> {
  let hit = derivedOf.get(nodePrivateKey);
  if (!hit) {
    hit = derive(nodePrivateKey);
    derivedOf.set(nodePrivateKey, hit);
  }
  return hit;
}

/**
 * Sign `jwt` with the HMAC key of `purpose`, under the header `{ alg: 'HS512', typ: 'JWT', kid }`.
 * The builder carries the claims and the times; this sets the header and signs. Throws when the node
 * key cannot give purpose keys (a key object that cannot be exported), rather than sign without one.
 */
export async function signFor(purpose: TokenPurpose, jwt: SignJWT, nodePrivateKey: CryptoKey): Promise<string> {
  const key = (await derivedFor(nodePrivateKey))?.byPurpose.get(purpose);
  if (!key?.signKey) throw new Error(`The node key gives no ${purpose} signing key: it cannot be exported.`);
  return jwt.setProtectedHeader({ alg: key.alg, typ: 'JWT', kid: key.kid }).sign(key.signKey);
}

/** The `kid` of a token's header, or undefined when there is none or the header does not read. */
function kidOf(token: string): unknown {
  try {
    return decodeProtectedHeader(token).kid;
  } catch {
    // Not a readable JWS header: verifyFor hands it to jwtVerify, which refuses it with the error it always gave.
    // eslint-disable-next-line aimeat/no-silent-catch -- undefined is the answer: no kid to read
    return undefined;
  }
}

/**
 * Verify `token` for `purpose`. A token whose kid names one of this node key's purpose keys (an HMAC
 * key, or a v1 Ed25519 key) is verified with that key and that key's algorithm alone, and refused
 * with TokenPurposeError when the purpose is another one; the signature and the times are checked
 * first, so an expired token of another purpose is refused as expired, as before. Any other token
 * (no kid: a token from before 2026-11-04) is verified with the node key under EdDSA, as before,
 * until LEGACY_NODE_KEY_TOKENS_UNTIL, and refused with LegacyNodeKeyTokenError from then on.
 * jose's own errors pass through unchanged.
 */
export async function verifyFor(
  purpose: TokenPurpose,
  token: string,
  node: { privateKey: CryptoKey; publicKey: CryptoKey },
  options: Omit<JWTVerifyOptions, 'algorithms'>,
): Promise<JWTVerifyResult> {
  const kid = kidOf(token);
  const signedWith = typeof kid === 'string' ? (await derivedFor(node.privateKey))?.byKid.get(kid) : undefined;
  if (!signedWith) {
    // The published node key's path, which a forger who can break Ed25519 could use, ends on 2027-02-03.
    const now = options.currentDate?.getTime() ?? Date.now();
    if (now >= LEGACY_NODE_KEY_TOKENS_UNTIL) throw new LegacyNodeKeyTokenError();
    return jwtVerify(token, node.publicKey, { ...options, algorithms: ['EdDSA'] });
  }
  const result = await jwtVerify(token, signedWith.verifyKey, { ...options, algorithms: [signedWith.alg] });
  if (signedWith.purpose !== purpose) throw new TokenPurposeError(signedWith.purpose, purpose);
  return result;
}

const SALT_MAC = 'aimeat-node-mac-v1';
/** The MAC keys of each node key, by label: derived on first use, the same in every process of a node. */
const macKeysOf = new WeakMap<CryptoKey, Map<string, Promise<Buffer | null>>>();

/**
 * A keyed digest of `data` that only this node computes: HMAC-SHA-256 under a key of `label`'s own,
 * HKDF-SHA256 over the node key's seed with the salt `aimeat-node-mac-v1` and the label, so it shares
 * no key with the token purposes. For a token claim that names a secret without revealing it to
 * whoever holds the token (an app grant names the access code it was minted under,
 * services/app/access-token.ts). 22 base64url characters (132 bits). Null when the node key cannot
 * be exported, as signFor then signs nothing.
 */
export async function nodeMac(label: string, data: string, nodePrivateKey: CryptoKey): Promise<string | null> {
  let byLabel = macKeysOf.get(nodePrivateKey);
  if (!byLabel) { byLabel = new Map(); macKeysOf.set(nodePrivateKey, byLabel); }
  let key = byLabel.get(label);
  if (!key) {
    key = (async () => {
      try {
        const jwk = await crypto.subtle.exportKey('jwk', nodePrivateKey);
        if (!jwk.d) return null;
        return Buffer.from(hkdfSync('sha256', Buffer.from(jwk.d, 'base64url'), SALT_MAC, `aimeat node mac: ${label}`, 32));
      } catch (err) {
        // A key that cannot be exported gives no MAC key, as derive() gives it no purpose keys.
        logger.debug('nodeMac: the node key cannot be exported, no MAC key', { error: String(err) });
        return null;
      }
    })();
    byLabel.set(label, key);
  }
  const k = await key;
  return k ? createHmac('sha256', k).update(data, 'utf8').digest('base64url').slice(0, 22) : null;
}
