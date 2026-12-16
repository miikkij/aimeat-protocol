/**
 * @file test/unit/relay-held-replay.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A relay envelope's signature is remembered for the whole time a hub may keep it
 *   (federation phase B.4, relay-hold.ts): a hub that handed it over once cannot hand it over again
 *   days later by claiming it kept it. Without `rememberUntil` the signature is forgotten after its
 *   own five-minute window, which is the hole this holds shut.
 * @usage pnpm exec vitest run test/unit/relay-held-replay.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (federation phase B.4).
 */
import { describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { signedMessageRefusalOnNode } from '../../src/services/signed-node-request.js';
import { nonceAccepted, NONCE_WINDOW_MS } from '../../src/services/request/nonce.js';
import { HOLD_MS } from '../../src/services/federation/network/relay-hold.js';

const onceOf = (sig: string) => createHash('sha256').update(Buffer.from(sig, 'base64')).digest('hex').slice(0, 32);

describe('a relay envelope taken once stays taken for the hold time', () => {
  const T0 = Date.parse('2026-12-01T10:00:00.000Z');
  const sentAt = new Date(T0).toISOString();

  it('taken with rememberUntil, the same signature is still spent three days later', async () => {
    const sig = randomBytes(64).toString('base64');
    expect(await signedMessageRefusalOnNode('aimeat-sender-a', sentAt, sig, T0 + 1000, T0 + HOLD_MS + NONCE_WINDOW_MS)).toBeNull();
    // Three days on, the one-time value is still held: a second hand-over is refused.
    expect(await nonceAccepted('signed:aimeat-sender-a', onceOf(sig), T0 + 3 * 86_400_000)).toBe(false);
    // Within the window, the replay check itself answers REPLAYED.
    expect((await signedMessageRefusalOnNode('aimeat-sender-a', sentAt, sig, T0 + 2000, T0 + HOLD_MS + NONCE_WINDOW_MS))?.code).toBe('REPLAYED');
  });

  it('taken without it, the signature is forgotten after its own window (the hole rememberUntil closes)', async () => {
    const sig = randomBytes(64).toString('base64');
    expect(await signedMessageRefusalOnNode('aimeat-sender-b', sentAt, sig, T0 + 1000)).toBeNull();
    expect(await nonceAccepted('signed:aimeat-sender-b', onceOf(sig), T0 + 3 * 86_400_000)).toBe(true);
  });
});
