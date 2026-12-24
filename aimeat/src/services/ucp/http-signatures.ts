/**
 * @file src/services/ucp/http-signatures.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description HTTP Message Signatures (RFC 9421) the way UCP 2026-08-25 uses them
 *   (docs/specification/signatures.md): signing the order webhooks this node sends, and verifying a
 *   platform's signed request against the keys in its own profile.
 *
 *   WHAT IS SIGNED. The signature base is the covered components, one per line as
 *   `"<name>": <value>`, then `"@signature-params": <the inner list and its parameters>`. A request
 *   covers `@method`, `@authority`, `@path`, `@query` when there is one, `ucp-agent` when the header
 *   is sent, `idempotency-key` when sent, and `content-digest` and `content-type` when there is a
 *   body. `Content-Digest` is `sha-256=:<base64>:` over the raw bytes (RFC 9530). The label is
 *   `sig1`; `alg` is never a parameter, because the key's `kty`/`crv` names it.
 *
 *   ECDSA signatures are the raw 64 bytes `r||s` (RFC 9421 §3.3.1), not DER; node:crypto gives that
 *   with `dsaEncoding: 'ieee-p1363'`.
 * @structure contentDigest · signatureBase · signMessage · verifyMessage · parseSignatureInput ·
 *   SIGNATURE_WINDOW_S · signatureRecent · spendUcpSignature
 * @usage const headers = signMessage({ method: 'POST', url, headers: { 'content-type': ... }, body }, key);
 * @version-history
 *   v1.1.2 — 2026-12-22 — The single use is of a signature in one form (oneForm): an ECDSA signature
 *     has a second valid form that anybody can compute (security review portion 34, F-fa68a9fcd9).
 *   v1.1.1 — 2026-12-14 — signatureValueOf: the verification and the single-use spend read the same
 *     member of the Signature header, the one Signature-Input names, so a replay with another label in
 *     front is refused as the same signature (change-prover on 3d9c6ac2f).
 *   v1.1.0 — 2026-12-14 — signatureRecent and spendUcpSignature: a received request signature counts
 *     only within five minutes of its `created` time, and a request that changes state counts once
 *     (auth/credential-strategies.ts asks the spend for those only; F-0fbbd776e5).
 *   v1.0.0 — 2026-10-08 — Initial (AI visibility, layer E: the own UCP checkout).
 */
import { createHash, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import type { PublicJwk } from './ucp-keys.js';
import { logger } from '../../utils/logger.js';
import { spendOnce } from '../ephemeral-claims.js';

export function contentDigest(body: Buffer | string): string {
  return `sha-256=:${createHash('sha256').update(body).digest('base64')}:`;
}

export interface MessageParts {
  method: string;
  /** The absolute URL the message is sent to. */
  url: string;
  /** Lower-case header names. */
  headers: Record<string, string | undefined>;
}

/** The value of one covered component, or null when the message does not have it. */
function componentValue(name: string, parts: MessageParts): string | null {
  const u = URL.parse(parts.url);
  if (!u) return null;
  switch (name) {
    case '@method': return parts.method.toUpperCase();
    case '@authority': return u.host.toLowerCase();
    case '@path': return u.pathname;
    case '@query': return u.search || '?';
    default: {
      const v = parts.headers[name];
      return v === undefined ? null : v.trim();
    }
  }
}

/** The signature base of RFC 9421 §2.5. Null when a covered component is missing. */
export function signatureBase(components: string[], params: string, parts: MessageParts): string | null {
  const lines: string[] = [];
  for (const c of components) {
    const v = componentValue(c, parts);
    if (v === null) return null;
    lines.push(`"${c}": ${v}`);
  }
  lines.push(`"@signature-params": ${params}`);
  return lines.join('\n');
}

/** The components UCP requires a message of this shape to cover. */
export function requiredComponents(parts: MessageParts, hasBody: boolean): string[] {
  const u = URL.parse(parts.url);
  const out = ['@method', '@authority', '@path'];
  if (u?.search) out.push('@query');
  if (parts.headers['ucp-agent'] !== undefined) out.push('ucp-agent');
  if (parts.headers['idempotency-key'] !== undefined) out.push('idempotency-key');
  if (hasBody) out.push('content-digest', 'content-type');
  return out;
}

/** Sign a message: returns the Content-Digest (with a body), Signature-Input and Signature headers. */
export function signMessage(
  parts: MessageParts, body: Buffer | string | null, key: { kid: string; privateKey: KeyObject },
  created = Math.floor(Date.now() / 1000),
): Record<string, string> {
  const headers: Record<string, string | undefined> = { ...parts.headers };
  const out: Record<string, string> = {};
  if (body !== null) {
    out['Content-Digest'] = contentDigest(body);
    headers['content-digest'] = out['Content-Digest'];
  }
  const components = requiredComponents({ ...parts, headers }, body !== null);
  const params = `(${components.map((c) => `"${c}"`).join(' ')});created=${created};keyid="${key.kid}"`;
  const base = signatureBase(components, params, { ...parts, headers });
  if (base === null) throw new Error('A covered component is missing from the message.');
  const isEc = key.privateKey.asymmetricKeyType === 'ec';
  const sig = sign(isEc ? 'sha256' : null, Buffer.from(base), isEc ? { key: key.privateKey, dsaEncoding: 'ieee-p1363' } : key.privateKey);
  out['Signature-Input'] = `sig1=${params}`;
  out.Signature = `sig1=:${sig.toString('base64')}:`;
  return out;
}

/** The parts of `Signature-Input: sig1=(...);created=..;keyid=".."`, or null. */
export function parseSignatureInput(header: string | undefined): { label: string; components: string[]; params: string; keyid: string | null } | null {
  if (!header) return null;
  const m = /^\s*([a-zA-Z0-9_-]+)=(\(([^)]*)\)(?:;[^,]*)?)/.exec(header);
  if (!m) return null;
  const components = (m[3] ?? '').match(/"[^"]+"/g)?.map((s) => s.slice(1, -1)) ?? [];
  const keyid = /;keyid="([^"]+)"/.exec(m[2] ?? '')?.[1] ?? null;
  return { label: m[1]!, components, params: m[2]!, keyid };
}

/**
 * The base64 value of the Signature header's member `label` (RFC 9421 `label=:…:`), or null. The
 * label must start the header or follow a comma, so `zsig1=:…:` is not read as `sig1`. Both the
 * verification and the single-use spend read the value here, so they read the same bytes.
 */
export function signatureValueOf(signatureHeader: string, label: string): string | null {
  return new RegExp(`(?:^|,)\\s*${label}=:([A-Za-z0-9+/=]+):`).exec(signatureHeader)?.[1] ?? null;
}

/** How far from now a received signature's `created` may be, in either direction, in seconds. */
export const SIGNATURE_WINDOW_S = 300;

/**
 * Is a received signature recent? Its `created` parameter is within SIGNATURE_WINDOW_S of now, and its
 * `expires` parameter, when it has one, has not passed. A signature without `created` is not recent:
 * RFC 9421 leaves replay protection to the application, and the time and the single use (below) are
 * that protection here. signMessage always writes `created`.
 */
export function signatureRecent(signatureInput: string | undefined, now = Date.now()): boolean {
  const input = parseSignatureInput(signatureInput);
  if (!input) return false;
  const created = /;created=(\d{1,12})(?:;|$)/.exec(input.params)?.[1];
  if (!created) return false;
  const nowS = Math.floor(now / 1000);
  if (Math.abs(nowS - Number(created)) > SIGNATURE_WINDOW_S) return false;
  const expires = /;expires=(\d{1,12})(?:;|$)/.exec(input.params)?.[1];
  return !expires || Number(expires) >= nowS;
}

/**
 * Spend a received signature: true the first time, on every process of the node (kind
 * 'ucp-signature' in services/ephemeral-claims.ts), false for the same signature again while
 * its `created` can still be recent. Two windows from now, because a `created` up to one window ahead
 * stays recent until one window after itself.
 */
export function spendUcpSignature(signatureHeader: string, signatureInput: string | undefined, now = Date.now()): Promise<boolean> {
  // The bytes are the ones verifyMessage checked: the member under the label Signature-Input
  // names. Taking the first `=:…:` let a replay put another label in front and be spent under new bytes.
  const label = parseSignatureInput(signatureInput)?.label;
  const bytes = (label ? signatureValueOf(signatureHeader, label) : null) ?? signatureHeader;
  const key = createHash('sha256').update(oneForm(Buffer.from(bytes, 'base64'))).digest('hex');
  return spendOnce('ucp-signature', key, now + 2 * SIGNATURE_WINDOW_S * 1000, now);
}

/** The order of the P-256 group. */
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

/**
 * One form for the two an ECDSA signature has: (r, s) and (r, n - s) are both valid for one message
 * and one key, and the second is computed without the key. The lower s stands for both. Two requests a
 * platform signs in the same second keep their own signatures, because each has its own r. A 64-byte
 * Ed25519 signature goes through the same mapping: it has one valid form, so nothing else meets it.
 */
function oneForm(signature: Buffer): Buffer {
  if (signature.length !== 64) return signature;
  const s = BigInt(`0x${signature.subarray(32).toString('hex')}`);
  if (s >= P256_N || s <= P256_N - s) return signature;
  return Buffer.concat([signature.subarray(0, 32), Buffer.from((P256_N - s).toString(16).padStart(64, '0'), 'hex')]);
}

export type VerifyResult ={ ok: true; kid: string } | { ok: false; code: 'signature_missing' | 'signature_invalid' | 'key_not_found' | 'digest_mismatch' | 'algorithm_unsupported' };

/** Verify a signed message against a key set (a profile's `keys[]`). */
export function verifyMessage(parts: MessageParts, body: Buffer | null, keys: PublicJwk[]): VerifyResult {
  const input = parseSignatureInput(parts.headers['signature-input']);
  const sigHeader = parts.headers.signature;
  if (!input || !sigHeader) return { ok: false, code: 'signature_missing' };
  const sigValue = signatureValueOf(sigHeader, input.label);
  if (!sigValue) return { ok: false, code: 'signature_invalid' };
  const required = requiredComponents(parts, !!body && body.length > 0);
  if (!required.every((c) => input.components.includes(c))) return { ok: false, code: 'signature_invalid' };
  if (body && body.length > 0 && parts.headers['content-digest'] !== contentDigest(body)) return { ok: false, code: 'digest_mismatch' };
  const jwk = keys.find((k) => k.kid === input.keyid);
  if (!jwk) return { ok: false, code: 'key_not_found' };
  const isEc = jwk.kty === 'EC' && jwk.crv === 'P-256';
  const isEd = jwk.kty === 'OKP' && jwk.crv === 'Ed25519';
  if (!isEc && !isEd) return { ok: false, code: 'algorithm_unsupported' };
  const base = signatureBase(input.components, input.params, parts);
  if (base === null) return { ok: false, code: 'signature_invalid' };
  try {
    const pub = createPublicKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, ...(jwk.y ? { y: jwk.y } : {}) }, format: 'jwk' });
    const sig = Buffer.from(sigValue, 'base64');
    const good = verify(isEc ? 'sha256' : null, Buffer.from(base), isEc ? { key: pub, dsaEncoding: 'ieee-p1363' } : pub, sig);
    return good ? { ok: true, kid: jwk.kid } : { ok: false, code: 'signature_invalid' };
  } catch (e) {
    // A key that does not import, or a signature of the wrong length, is an invalid signature.
    logger.warn('ucp: a signature could not be checked', { kid: jwk.kid, error: String(e) });
    return { ok: false, code: 'signature_invalid' };
  }
}
