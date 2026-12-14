/**
 * @file test/unit/ucp-signature-replay-decoy-label.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A state-changing UCP request is taken once (auth/credential-strategies.ts asks
 *   verifyMessage, then spendUcpSignature). verifyMessage checks the signature under the label the
 *   Signature-Input names; spendUcpSignature spends the first `=:…:` in the Signature header. A replay
 *   that puts another label in front of the real one verifies and is spent under new bytes.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ucp-signature-replay-decoy-label.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (change-prover, commit 3d9c6ac2f).
 */
import { describe, it, expect } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { signMessage, verifyMessage, spendUcpSignature } from '../../src/services/ucp/http-signatures.js';

describe('a replayed state-changing UCP request', () => {
  it('is refused when another label is put in front of the signature', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const jwk = { ...(publicKey.export({ format: 'jwk' }) as { kty: string; crv: string; x: string }), kid: 'plat-1' };
    const parts = {
      method: 'POST', url: 'https://node-a.example/ucp/2026-08-25/checkout-sessions',
      headers: { 'content-type': 'application/json', 'ucp-agent': 'profile="https://p.example/ucp"' } as Record<string, string>,
    };
    const body = JSON.stringify({ line_items: [{ id: 'x', quantity: 1 }] });
    const h = signMessage(parts, body, { kid: 'plat-1', privateKey });
    const received = (signature: string) => ({ ...parts, headers: { ...parts.headers,
      'content-digest': h['Content-Digest']!, 'signature-input': h['Signature-Input']!, signature } });

    // The first request: verifies, spent.
    expect(verifyMessage(received(h.Signature!), Buffer.from(body), [jwk as never]).ok).toBe(true);
    const input = h['Signature-Input'];
    expect(await spendUcpSignature(h.Signature!, input)).toBe(true);
    // The plain replay: refused.
    expect(await spendUcpSignature(h.Signature!, input)).toBe(false);

    // The same signed request again, with another label in front: still verifies...
    const replay = `zz=:${Buffer.from(`decoy-${Date.now()}`).toString('base64')}:, ${h.Signature}`;
    expect(verifyMessage(received(replay), Buffer.from(body), [jwk as never]).ok).toBe(true);
    // ...so the spend must refuse it as the same signature.
    expect(await spendUcpSignature(replay, input)).toBe(false);
  });
});
