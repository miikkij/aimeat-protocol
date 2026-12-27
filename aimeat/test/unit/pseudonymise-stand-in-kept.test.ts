/**
 * @file test/unit/pseudonymise-stand-in-kept.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A stand-in is not protected a second time (services/classification/internal/pseudonymise.ts).
 *   A stand-in's eight hex characters can all be digits and start with 0, which the Finnish phone
 *   rule reads as a phone number, so an email's stand-in became `[email-[phone-…]]`. The email rule
 *   runs before the phone rule, so this happened at random with the node's key, and a test of the
 *   regulated gate failed about one run in a few hundred. Red on the old code.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pseudonymise-stand-in-kept.test.ts
 * @version-history
 *   2026-12-14 — Initial (found as a flaky regulated-gate-paths run, secaudit 2026-12, portion 10).
 */
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { protectValue } from '../../src/services/classification/internal/pseudonymise.js';

describe('a stand-in that reads as a phone number', () => {
  const key = randomBytes(32);

  it('is left as it is in a text that holds it already', () => {
    const text = 'write to [email-04012345] or [phone-09876543] today';
    expect(protectValue(text, key, 'c1').value).toBe(text);
  });

  it('is not protected again when the same pass made it', () => {
    // Find an email whose stand-in in this container is all digits and starts with 0.
    for (let i = 0; i < 200_000; i++) {
      const email = `person${i}@example.com`;
      const once = protectValue(email, key, 'c1').value as string;
      if (/^\[email-0\d{7}\]$/.test(once)) {
        expect(protectValue(`mail ${email} now`, key, 'c1').value).toBe(`mail ${once} now`);
        return;
      }
    }
    throw new Error('no all-digit stand-in found in 200 000 tries');
  });

  it('a real phone number beside it is still protected', () => {
    const out = protectValue('call 040 1234567 or [email-04012345]', key, 'c1').value as string;
    expect(out).toMatch(/^call \[phone-[0-9a-f]{8}\] or \[email-04012345\]$/);
  });
});
