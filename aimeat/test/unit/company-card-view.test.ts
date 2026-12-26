/**
 * @file test/unit/company-card-view.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a customer card shows about the company behind a business id (services/
 *   company-verification/view.ts cardView). Any account can write any business id on its own company, so
 *   the card may not take the newest company's list as the customer's list of signatories (coherence
 *   review of portion 44, C1).
 * @structure one company · two companies with one id · none
 * @usage pnpm vitest run test/unit/company-card-view.test.ts
 * @version-history
 *   v1.0.2 — 2026-12-25 — The setup makes the owner's account; no assertion changed.
 *   v1.0.1 — 2026-12-24 — The companies of the fixture have a stored verified register check, without which
 *     nobody is named (test/unit/company-signatories-visible.test.ts). No assertion changed.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage } from '../../src/storage/interface.js';
import type { CompanySignatory } from '../../src/models/company-verification-schemas.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { cardView } from '../../src/services/company-verification/view.js';

const ID = '0112038-9';
let storage: Storage;

const signatory = (name: string, owner: string): CompanySignatory => ({
  id: `s-${name}`, name, role: 'managing director', rule: 'alone', account: null, proposedBy: null,
  source: { kind: 'trade-register-extract', storageKey: 'extract.pdf', sha256: 'aa', extractDate: '2026-12-01' },
  confirmedBy: owner, confirmedAt: '2026-12-02T08:00:00.000Z',
});

async function company(owner: string, slug: string, name: string, signs: string) {
  await standingAccount(storage, owner);
  const c = await createCompany(storage, `${owner}@node-view`, { name, slug, businessId: ID } as Parameters<typeof createCompany>[2]);
  await storage.setCompanyVerification(c.id, {
    // The register confirms the company: since 2026-12-24 its signatories are named only then.
    verification: { businessId: {
      source: 'ytj', value: ID, state: 'verified', checkedAt: '2026-12-02T08:00:00.000Z', attemptedAt: '2026-12-02T08:00:00.000Z',
      registeredName: name, nameMatches: true, checkedName: name,
    } },
    signatories: { list: [signatory(signs, `${owner}@node-view`)], proposal: null },
  } as Parameters<Storage['setCompanyVerification']>[1]);
  return c;
}

beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });

describe('the company behind a business id on a customer card', () => {
  it('shows the one company with its signatories and says that the account behind it is not checked', async () => {
    await company('alice', 'alice-oy', 'Alice Oy', 'Alice Example');
    const v = await cardView({ storage }, ` ${ID} `) as Record<string, unknown>;
    expect(v).toMatchObject({ found: true, companies: 1, account_checked: false, company_name: 'Alice Oy' });
    expect((v['signatories'] as { name: string }[]).map((s) => s.name)).toEqual(['Alice Example']);
  });

  it('names nobody when two companies on this server have the id, and says how many there are', async () => {
    await company('alice', 'alice-oy', 'Alice Oy', 'Alice Example');
    await company('erin', 'alice-oy-2', 'Alice Oy', 'Erin Impostor');
    const v = await cardView({ storage }, ID) as Record<string, unknown>;
    expect(JSON.stringify(v), 'a signatory of one of the companies was shown').not.toContain('Impostor');
    expect(v).toMatchObject({ found: true, companies: 2, company_name: null, business_id: null, vat_id: null, signatories: [] });
  });

  it('answers not found for an id no company here has, and nothing without an id', async () => {
    expect(await cardView({ storage }, ID)).toEqual({ found: false, business_id: ID });
    expect(await cardView({ storage }, null)).toBeNull();
  });
});
