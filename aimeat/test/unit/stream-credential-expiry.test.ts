/**
 * @file test/unit/stream-credential-expiry.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The question a live event stream asks again while it runs (auth/stream-credential.ts,
 *   routes/sse.ts) ends it when its token is past its own expiry (F-74bb309119).
 *   - Red before the fix: a token past its exp still answered "honoured", so the stream went on.
 *   - The use kept: a token inside its life is honoured, and says why when it is not.
 * @usage cd aimeat && pnpm exec vitest run test/unit/stream-credential-expiry.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (F-74bb309119).
 */
import { describe, it, expect } from 'vitest';
import { streamCredentialRevoked, streamCredentialEnd, type StreamCredential } from '../../src/auth/stream-credential.js';
import type { VerifiedToken } from '../../src/auth/jwt.js';
import type { Storage } from '../../src/storage/interface.js';

const storage = {} as Storage;
const nowS = (): number => Math.floor(Date.now() / 1000);
const credential = (exp: number): StreamCredential => ({
  token: `eyJ.${exp}.sig`,
  verified: { sub: 'helper#carol@node-a', owner: 'carol', node: 'node-a', roles: ['agent'], scopes: ['memory:read'], exp } as VerifiedToken,
});

describe('a stream credential past its expiry', () => {
  it('is no longer honoured, and the reason is expired', async () => {
    expect(await streamCredentialRevoked(storage, credential(nowS() - 1))).toBe(true);
    expect(await streamCredentialEnd(storage, credential(nowS() - 1))).toBe('expired');
  });

  it('a token inside its life is honoured', async () => {
    expect(await streamCredentialRevoked(storage, credential(nowS() + 600))).toBe(false);
    expect(await streamCredentialEnd(storage, credential(nowS() + 600))).toBeNull();
  });
});
