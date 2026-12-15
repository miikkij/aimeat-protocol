/**
 * @file test/unit/company-address-next-step.test.ts
 * @description companyAddress() and companyAddressNextStep(): the create answer says what a company's
 *   address shows while it serves no page and the step that puts one there, and says nothing when the
 *   address serves a page (sixth chat walk, 2026-12-15). A node that serves no company addresses gives
 *   out no address, and the answer says the company has no public address there (seventh chat walk).
 *
 *   FIRST FAIL: before the sixth walk's change the function did not exist, and the create answer named
 *   neither. Before the seventh walk's change companyAddress() built an address from the derived host
 *   with the co origin off, and the create answer said nothing: the last two cases failed on it.
 * @version-history
 *   v1.1.0 — 2026-12-15 — No address with the co origin off, and the answer says so (seventh chat walk).
 *   v1.0.0 — 2026-12-15 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { companyAddress, companyAddressNextStep } from '../../src/services/company/company-service.js';
import type { AimeatConfig } from '../../src/config.js';
import type { CompanyRecord } from '../../src/models/company-schemas.js';

const config = (over: Partial<AimeatConfig> = {}) =>
  ({ baseUrl: 'https://example.test', coHost: 'co.example.test', coOriginEnabled: true, ...over }) as unknown as AimeatConfig;
const company = (frontPage: CompanyRecord['frontPage']) => ({ slug: 'alice-oy', frontPage }) as unknown as CompanyRecord;

describe('companyAddressNextStep', () => {
  it('names the address, says it answers not-found, and names both steps while it serves no page', () => {
    const out = companyAddressNextStep(config(), company({ kind: 'none' } as CompanyRecord['frontPage']));
    expect('address_shows' in out && out.address_shows).toContain('https://alice-oy.co.example.test');
    expect('address_shows' in out && out.address_shows).toContain('not-found');
    expect('next_step' in out && out.next_step).toContain('aimeat_company_portfolio_publish');
    expect('next_step' in out && out.next_step).toContain('aimeat_company_front_page');
  });

  it('says nothing when the address serves a page', () => {
    for (const kind of ['app', 'portfolio', 'redirect'] as const) {
      expect(companyAddressNextStep(config(), company({ kind, target: 'x' } as CompanyRecord['frontPage']))).toEqual({});
    }
  });

  it('gives no address when the node serves no company addresses, though the host is derived', () => {
    // A fleet place sets no AIMEAT_CO_ORIGIN_ENABLED, and config.ts still derives coHost from its address.
    const none = company({ kind: 'none' } as CompanyRecord['frontPage']);
    expect(companyAddress(config({ coOriginEnabled: false }), none)).toBeNull();
    expect(companyAddress(config({ coHost: '' }), none)).toBeNull();
    expect(companyAddress(config(), none)).toBe('https://alice-oy.co.example.test');
  });

  it('says the company has no public address when the node serves none, and names no address or page step', () => {
    for (const off of [config({ coOriginEnabled: false }), config({ coHost: '' })]) {
      for (const kind of ['none', 'app'] as const) {
        const out = companyAddressNextStep(off, company({ kind, target: 'x' } as CompanyRecord['frontPage']));
        expect('address_shows' in out && out.address_shows).toContain('No public address');
        expect('next_step' in out && out.next_step).toContain('Do not give them an address');
        expect(JSON.stringify(out)).not.toContain('co.example.test');
        expect('next_step' in out && out.next_step).not.toContain('aimeat_company_portfolio_publish');
      }
    }
  });
});
