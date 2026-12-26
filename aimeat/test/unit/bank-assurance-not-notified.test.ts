/**
 * @file test/unit/bank-assurance-not-notified.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A level of assurance named for a scheme that is not notified to the EU
 *   (http://eidas.europa.eu/LoA/NotNotified/<level>) is a level the bank stated, so it decides and the
 *   operator's setting does not (services/account/identity-proof.ts assuranceOfAcr, assuranceOfBank).
 *   Usage kept: the setting decides for an answer that names no level.
 * @usage cd aimeat && pnpm exec vitest run test/unit/bank-assurance-not-notified.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77).
 */
import { describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { assuranceOfAcr, assuranceOfBank } from '../../src/services/account/identity-proof.js';

const BANK = 'https://bank.example';
const NOT_NOTIFIED = 'http://eidas.europa.eu/LoA/NotNotified';
const setTo = (level: string) => ({ ftnProviderUrl: BANK, ftnProviderLevels: `${BANK}=${level}` }) as unknown as AimeatConfig;

describe('a level named for a scheme that is not notified', () => {
  it.each(['low', 'substantial', 'high'])('%s decides, with an operator setting of high and of low', level => {
    // toEqual: no assuranceFrom, which would say that the level came from the setting.
    expect(assuranceOfBank(setTo('high'), `${NOT_NOTIFIED}/${level}`)).toEqual({ assurance: level });
    expect(assuranceOfBank(setTo('low'), `${NOT_NOTIFIED}/${level}`)).toEqual({ assurance: level });
  });

  it('is read in any letter case and with spaces around it, as the other forms are', () => {
    expect(assuranceOfAcr(` ${NOT_NOTIFIED.toUpperCase()}/LOW `)).toBe('low');
    expect(assuranceOfAcr('http://eidas.europa.eu/loa/notnotified/Substantial')).toBe('substantial');
  });

  it.each([undefined, null, '', 'urn:bank:sign-in', NOT_NOTIFIED, `${NOT_NOTIFIED}/`, `${NOT_NOTIFIED}/strong`, 'http://eidas.europa.eu/LoA/Other/low'])(
    'kept: %s names no level, so the operator\'s setting decides', acr => {
      expect(assuranceOfAcr(acr)).toBeNull();
      expect(assuranceOfBank(setTo('high'), acr)).toEqual({ assurance: 'high', assuranceFrom: 'setting' });
    });

  it('kept: the notified form and the Finnish Trust Network\'s are read as before', () => {
    expect(['http://eidas.europa.eu/LoA/low', 'http://eidas.europa.eu/LoA/high', 'http://ftn.ficora.fi/2017/loa2', 'http://ftn.ficora.fi/2017/loa3'].map(assuranceOfAcr))
      .toEqual(['low', 'high', 'substantial', 'high']);
  });
});
