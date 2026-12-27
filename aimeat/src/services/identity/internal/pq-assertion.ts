/**
 * @file src/services/identity/internal/pq-assertion.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The post-quantum half of a v2 agent's token assertion (POST /v1/agents/v2/token): a
 *   compact JWS with `alg: "ML-DSA-65"` over the SAME payload segment as the agent's EdDSA assertion,
 *   sent as `assertion_pq` (decision of 2026-12-03, "A post-quantum signature is Ed25519 and ML-DSA-65
 *   side by side, both must verify").
 *
 *   THE PIN. The agent's ML-DSA-65 key is pinned from its first exchange that carries one: the key
 *   travels in the JWS header as `pub` (base64url of its 1952 bytes), and it is taken only after the
 *   EdDSA assertion verified under the agent's pinned Ed25519 key and the ML-DSA-65 JWS verified
 *   under the key it names, over the same payload. From then on an exchange without a valid
 *   `assertion_pq` is refused ("Once a peer has published an ML-DSA key, an Ed25519-only message from
 *   it is refused"). An agent that never sends one keeps working on Ed25519 alone.
 *
 *   ORDER. The route calls this after the EdDSA check and before the assertion is spent, so a refused
 *   exchange writes nothing; the pin is written after the spend, with the token.
 * @structure PqAssertionCheck · pqAssertionCheck(assertion, assertionPq, pinned)
 * @usage
 *   const pq = pqAssertionCheck(assertion, body.assertion_pq, agent.pqPublicKey);
 *   if (!pq.ok) return refuse(pq.code, pq.message);
 * @version-history
 *   v1.0.0 — 2026-12-03 — Initial (wish-core-a-key-names-its-algorithm-and-the-node-signs-with-hybri).
 */
import { ML_DSA_65, mlDsaJwsVerify, mlDsaPublicKeyProblem } from '../../../auth/node-pq-key.js';

export type PqAssertionCheck =
  | { ok: true; pin?: string }
  | { ok: false; code: 'PQ_SIGNATURE_REQUIRED' | 'PQ_SIGNATURE_INVALID'; message: string };

const invalid = (message: string): PqAssertionCheck => ({ ok: false, code: 'PQ_SIGNATURE_INVALID', message });

/** The `pub` an ML-DSA-65 JWS names in its header, as base64, or the reason there is none to use. */
function headerKey(jws: string): { key: string } | { problem: string } {
  const [h] = jws.split('.');
  let header: { alg?: unknown; pub?: unknown };
  try {
    header = JSON.parse(Buffer.from(h ?? '', 'base64url').toString('utf8')) as { alg?: unknown; pub?: unknown };
  } catch (err) {
    return { problem: `assertion_pq has no readable header: ${(err as Error).message}` };
  }
  if (header.alg !== ML_DSA_65) return { problem: 'assertion_pq must be signed with ML-DSA-65.' };
  if (typeof header.pub !== 'string') return { problem: 'The first assertion_pq names the agent\'s ML-DSA-65 public key in its header as `pub`.' };
  const key = Buffer.from(header.pub, 'base64url').toString('base64');
  const problem = mlDsaPublicKeyProblem(key);
  return problem ? { problem } : { key };
}

/**
 * Check `assertionPq` against the agent's EdDSA `assertion` (already verified) and its pinned
 * ML-DSA-65 key. `pin` is the key to pin when the agent had none and this one verified.
 */
export function pqAssertionCheck(assertion: string, assertionPq: unknown, pinned: string | null | undefined, pinnedAt?: string | null): PqAssertionCheck {
  const payload = assertion.split('.')[1];
  if (assertionPq === undefined || assertionPq === null) {
    if (!pinned) return { ok: true };
    return {
      ok: false, code: 'PQ_SIGNATURE_REQUIRED',
      message: `This agent has signed its assertions with ML-DSA-65 since ${pinnedAt ?? 'earlier'}: send assertion_pq, an ML-DSA-65 JWS over the same payload, with the assertion.`,
    };
  }
  if (typeof assertionPq !== 'string') return invalid('assertion_pq must be a compact JWS.');
  let key = pinned ?? null;
  if (!key) {
    const named = headerKey(assertionPq);
    if ('problem' in named) return invalid(named.problem);
    key = named.key;
  }
  let verified: ReturnType<typeof mlDsaJwsVerify>;
  try {
    verified = mlDsaJwsVerify(key, assertionPq);
  } catch (err) {
    return invalid(`assertion_pq does not read: ${(err as Error).message}`);
  }
  if (!verified) return invalid('assertion_pq is not signed by the agent\'s ML-DSA-65 key.');
  if (verified.payloadSegment !== payload) return invalid('assertion_pq must carry the same payload as the assertion.');
  return pinned ? { ok: true } : { ok: true, pin: key };
}
