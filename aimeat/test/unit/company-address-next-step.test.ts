/**
 * @file test/unit/company-address-next-step.test.ts
 * @description companyAddressNextStep(): the create answer says what a company's address shows while it
 *   serves no page and the step that puts one there, and says nothing when the address serves a page or
 *   when the node serves no company addresses (sixth chat walk, 2026-12-15).
 *
 *   FIRST FAIL: before the change the function did not exist, and the create answer named neither.
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { companyAddressNextStep } from '../../src/services/company/company-service.js';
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

  it('says nothing when the node serves no company addresses', () => {
    const none = company({ kind: 'none' } as CompanyRecord['frontPage']);
    expect(companyAddressNextStep(config({ coOriginEnabled: false }), none)).toEqual({});
    expect(companyAddressNextStep(config({ coHost: undefined }), none)).toEqual({});
  });
});
