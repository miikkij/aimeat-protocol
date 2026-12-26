/**
 * @file test/unit/compliance-measures-es.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The server's safeguards in a Spanish balancing test (services/compliance/internal/measures-es.ts)
 *   say the same as the English ones for each setting: the same areas in the same order, the same
 *   numbers, one sentence each, and never the English text.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-measures-es.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { measuresFromConfig } from '../../src/services/compliance/internal/agreements-generate.js';
import { measuresInLanguage } from '../../src/services/compliance/internal/measures-es.js';

const BARE = {
  baseUrl: 'http://localhost:40050', registrationMode: 'open', federationAuthPolicy: 'disabled',
  classificationMode: 'off', consentAuditRetentionDays: 365, signInLockout: 'off',
};
const FULL = {
  baseUrl: 'https://server.example', encryptionKey: 'k', totpEnabled: true, passkeyEnabled: true, signInLockout: 'on',
  passwordLockoutAttempts: 7, passwordLockoutMinutes: 13, classificationMode: 'all', registrationMode: 'invite',
  federationAuthPolicy: 'specific_peers', consentAuditRetentionDays: 731,
};
const CASES: Record<string, object> = {
  bare: BARE, full: FULL,
  'oauth, all peers': { ...FULL, registrationMode: 'oauth', federationAuthPolicy: 'all_peers' },
  closed: { ...FULL, registrationMode: 'closed' },
};
const sentences = (text: string) => text.split(/\. |\.$/).filter(Boolean).length;
const numbers = (text: string) => (text.match(/\d+/g) ?? []).sort();

describe('the safeguards in Spanish', () => {
  for (const [name, config] of Object.entries(CASES)) {
    it(`match the English ones: ${name}`, () => {
      const en = measuresFromConfig(config as AimeatConfig, 'en');
      const es = measuresInLanguage(config as AimeatConfig, 'es');
      expect(es.map(m => m.area)).toEqual(en.map(m => m.area));
      es.forEach((m, i) => {
        expect(m.text).not.toBe(en[i]!.text);
        expect(numbers(m.text), m.area).toEqual(numbers(en[i]!.text));
        expect(sentences(m.text), m.area).toBe(sentences(en[i]!.text));
      });
    });
  }
  it('leaves Finnish and English to the agreement\'s own sentences', () => {
    for (const lang of ['fi', 'en'] as const) {
      expect(measuresInLanguage(FULL as AimeatConfig, lang)).toEqual(measuresFromConfig(FULL as AimeatConfig, lang));
    }
  });
});
