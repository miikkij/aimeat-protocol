/**
 * @file test/unit/ucp-signature-recent-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A UCP platform's request signature counts within five minutes of its `created` time
 *   (signatureRecent, every request), and a request that changes state counts once (spendUcpSignature,
 *   which auth/credential-strategies.ts asks for every method but GET and HEAD, without an
 *   Idempotency-Key; F-0fbbd776e5). The route level, with the host binding, the repeated read that is
 *   answered and the repeated write that is refused, is test 18b of e2e-agent-checkout.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ucp-signature-recent-once.test.ts
 * @version-history
 *   v1.0.2 — 2026-12-24 — One time for the whole test: a second that passed between two readings made the
 *     two signatures the same one.
 *   v1.0.1 — 2026-12-14 — The spend takes the Signature-Input too, as the route passes it.
 *   v1.0.0 — 2026-12-14 — Initial (F-0fbbd776e5).
 */
import { describe, it, expect } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { signMessage, signatureRecent, spendUcpSignature } from '../../src/services/ucp/http-signatures.js';

const key = { kid: 'plat-1', privateKey: generateKeyPairSync('ed25519').privateKey };
const signed = (created: number): Record<string, string> =>
  signMessage({ method: 'GET', url: 'https://node-a.example/ucp/2026-08-25/orders/x', headers: { 'ucp-agent': 'profile="https://p.example/ucp"' } }, null, key, created);
const nowS = (): number => Math.floor(Date.now() / 1000);

describe('a received UCP signature', () => {
  it('is recent within five minutes of its created time, either way, and not without one', () => {
    expect(signatureRecent(signed(nowS())['Signature-Input'])).toBe(true);
    expect(signatureRecent(signed(nowS() - 290)['Signature-Input'])).toBe(true);
    expect(signatureRecent(signed(nowS() - 600)['Signature-Input'])).toBe(false);
    expect(signatureRecent(signed(nowS() + 600)['Signature-Input'])).toBe(false);
    expect(signatureRecent('sig1=("@method");keyid="plat-1"')).toBe(false);
    expect(signatureRecent(`sig1=("@method");created=${nowS()};expires=${nowS() - 1};keyid="plat-1"`)).toBe(false);
  });

  it('the spend a state-changing request asks takes a signature once; a new signature is taken again', async () => {
    const now = nowS();
    const first = signed(now - 1);
    expect(await spendUcpSignature(first.Signature, first['Signature-Input'])).toBe(true);
    expect(await spendUcpSignature(first.Signature, first['Signature-Input'])).toBe(false);
    const other = signed(now - 2);
    expect(await spendUcpSignature(other.Signature, other['Signature-Input'])).toBe(true);
  });
});
