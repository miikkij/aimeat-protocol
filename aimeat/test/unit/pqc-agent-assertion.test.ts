/**
 * @file test/unit/pqc-agent-assertion.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The post-quantum half of a v2 agent's token assertion (services/identity/internal/pq-assertion.ts).
 *
 *   WHAT THIS PINS (decisions of 2026-12-03, side by side and no Ed25519-only once pinned).
 *   - An agent with no pinned key and no assertion_pq passes (it keeps working on Ed25519 alone).
 *   - A first assertion_pq that names its key and verifies over the same payload answers that key to pin.
 *   - With a pinned key, an exchange without assertion_pq is refused (PQ_SIGNATURE_REQUIRED), and one
 *     signed with another key, over another payload, or naming another algorithm is refused
 *     (PQ_SIGNATURE_INVALID). A pinned key is never replaced by the `pub` a later header names.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pqc-agent-assertion.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-03 — Initial (wish-core-a-key-names-its-algorithm-and-the-node-signs-with-hybri).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { deriveNodeMlDsaKey, mlDsaJws } from '../../src/auth/node-pq-key.js';
import { pqAssertionCheck } from '../../src/services/identity/internal/pq-assertion.js';

const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** An EdDSA-shaped compact assertion; its Ed25519 half is checked by the route before this. */
const assertion = (claims: Record<string, unknown>) => `${b64u({ alg: 'EdDSA' })}.${b64u(claims)}.sig`;

let agentKey: ReturnType<typeof deriveNodeMlDsaKey>;
let otherKey: ReturnType<typeof deriveNodeMlDsaKey>;
const A = assertion({ sub: 'bot#alice@node', aud: 'node', jti: 'j-1', exp: 1 });
const B = assertion({ sub: 'bot#alice@node', aud: 'node', jti: 'j-2', exp: 1 });
const pqOf = (key: typeof agentKey, a: string, extra: Record<string, unknown> = { pub: key.publicJwk.pub }) => mlDsaJws(key, extra, a.split('.')[1]);

beforeAll(async () => {
  agentKey = deriveNodeMlDsaKey((await generateKeyPair()).privateKey);
  otherKey = deriveNodeMlDsaKey((await generateKeyPair()).privateKey);
});

describe('an agent with no pinned key', () => {
  it('passes without assertion_pq', () => {
    expect(pqAssertionCheck(A, undefined, null)).toEqual({ ok: true });
  });

  it('pins the key its first assertion_pq names and verifies', () => {
    expect(pqAssertionCheck(A, pqOf(agentKey, A), null)).toEqual({ ok: true, pin: agentKey.publicKey });
  });

  it('refuses an assertion_pq without `pub`, over another payload, or naming a key it is not signed with', () => {
    expect(pqAssertionCheck(A, pqOf(agentKey, A, {}), null)).toMatchObject({ ok: false, code: 'PQ_SIGNATURE_INVALID', message: expect.stringMatching(/pub/) });
    expect(pqAssertionCheck(A, pqOf(agentKey, B), null)).toMatchObject({ ok: false, code: 'PQ_SIGNATURE_INVALID', message: expect.stringMatching(/same payload/) });
    expect(pqAssertionCheck(A, pqOf(agentKey, A, { pub: otherKey.publicJwk.pub }), null)).toMatchObject({ ok: false, code: 'PQ_SIGNATURE_INVALID' });
    expect(pqAssertionCheck(A, 42, null)).toMatchObject({ ok: false, code: 'PQ_SIGNATURE_INVALID' });
  });
});

describe('an agent whose key is pinned', () => {
  it('refuses an exchange without assertion_pq', () => {
    expect(pqAssertionCheck(A, undefined, agentKey.publicKey, '2026-12-03T12:00:00.000Z'))
      .toMatchObject({ ok: false, code: 'PQ_SIGNATURE_REQUIRED', message: expect.stringMatching(/2026-12-03/) });
  });

  it('passes the agent\'s own assertion_pq and pins nothing new', () => {
    expect(pqAssertionCheck(A, pqOf(agentKey, A), agentKey.publicKey)).toEqual({ ok: true });
  });

  it('refuses one signed with another key, even when its header names that other key', () => {
    expect(pqAssertionCheck(A, pqOf(otherKey, A), agentKey.publicKey)).toMatchObject({ ok: false, code: 'PQ_SIGNATURE_INVALID' });
  });

  it('refuses one naming another algorithm', () => {
    const [, p] = A.split('.');
    const forged = `${b64u({ alg: 'EdDSA', pub: agentKey.publicJwk.pub })}.${p}.AAAA`;
    expect(pqAssertionCheck(A, forged, agentKey.publicKey)).toMatchObject({ ok: false, code: 'PQ_SIGNATURE_INVALID' });
  });
});
