/**
 * @file test/unit/company-page-beside-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's own page (services/company/company-portfolio.ts) is stored only while its owner's
 *   account stands, as the personal page is: an account erased while the page was being stored keeps no
 *   file under its freed name. Publishing and replacing the page work as before. The erasure is the real
 *   one (eraseOwner). SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-page-beside-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review R2, note N2).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { companyPortfolioKey, publishCompanyPortfolio, readCompanyPortfolioPage } from '../../src/services/company/company-portfolio.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';

requirePostgresWhenAsked('company-page-beside-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
const page = (words: string) => `<!doctype html><html><body>${words}</body></html>`;

async function company(s: TestStorage, p: People): Promise<string> {
  return (await createCompany(s, p.aliceGhii, { name: 'Alice Oy', slug: `co-${randomUUID().slice(0, 8)}` } as never)).id;
}
const publish = (s: TestStorage, p: People, id: string, words: string) =>
  publishCompanyPortfolio(config, s, p.aliceGhii, id, page(words), { principal: p.star, pipeline: 'test' });

describe.each(names)('a company\'s page and the account it belongs to (%s)', which => {
  afterEach(() => { delete (storageOf(which) as unknown as Record<string, unknown>).createStorageFile; });

  it('FAILURE: an account erased right before the page is stored keeps no page', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const id = await company(s, p);
    const real = s.createStorageFile.bind(s);
    let first = true;
    (s as unknown as Record<string, unknown>).createStorageFile = async (...args: Parameters<typeof real>) => {
      if (first) { first = false; await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig); }
      return real(...args);
    };
    const answer = await publish(s, p, id, 'late').then(() => 'stored', (e: { code?: string }) => e.code);
    expect(await s.getStorageFileMeta(p.aliceGhii, companyPortfolioKey(id))).toBeNull();
    expect(answer).toBe('ACCOUNT_GONE');
  }, 60_000);

  it('usage: the page is published, served and replaced', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const id = await company(s, p);
    const out = await publish(s, p, id, 'one');
    expect(out.company.frontPage.kind).toBe('portfolio');
    const again = await publish(s, p, id, 'two');
    expect((await readCompanyPortfolioPage(s, again.company))?.html).toContain('two');
    expect((await s.listStorageFiles(p.aliceGhii)).filter(f => f.key === companyPortfolioKey(id))).toHaveLength(1);
  });
});
