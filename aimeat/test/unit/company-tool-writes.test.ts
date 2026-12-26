/**
 * @file test/unit/company-tool-writes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a write to a company does beside the row: the connector's update sends what the caller
 *   sent and nothing else (tool-dispatch/tool-call-defs-companies.ts); the node's own tools tell the
 *   owner's pages after the write (mcp/companies.ts); the company page uses the account's file quota
 *   (services/company/company-portfolio.ts); and the account export holds the register checks, the
 *   signatories and the e-invoice account's id without its key (services/owner-export/internal/export-records.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-tool-writes.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CompanyRecord } from '../../src/models/company-schemas.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerCompanyTools } from '../../src/mcp/companies.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { companyPortfolioKey, publishCompanyPortfolio } from '../../src/services/company/company-portfolio.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { onChangeEvent, type ChangeEvent } from '../../src/services/event-bus.js';
import { exportAccountRecords } from '../../src/services/owner-export/internal/export-records.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { companyCliTools } from '../../src/tool-dispatch/tool-call-defs-companies.js';

const NODE = 'co-writes';
const OWNER = `alice@${NODE}`;
let storage: Storage & { close?(): void | Promise<void> };
let config: AimeatConfig;
let company: CompanyRecord;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  config = { ...loadConfig({ checkSettings: false }).config, nodeId: NODE };
  await storage.createOwner({ name: 'alice', displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: '2026-01-01T00:00:00.000Z' });
});
afterAll(async () => { await storage.close?.(); });
beforeEach(async () => { company = await createCompany(storage, OWNER, { name: 'Alice Oy', slug: `alice-${randomUUID().slice(0, 8)}`, iban: 'FI2112345600000785' } as never); });

describe('aimeat_company_update through the connector', () => {
  const update = async (input: Record<string, unknown>) => {
    const puts: { path: string; body: unknown }[] = [];
    const client = {
      get: async () => ({ ok: true, data: { company } }),
      put: async (path: string, body: unknown) => { puts.push({ path, body }); return { ok: true, data: { company } }; },
      post: async () => ({ ok: true, data: {} }), delete: async () => ({ ok: true, data: {} }),
    };
    const out = await companyCliTools.find(t => t.name === 'aimeat_company_update')!.handler({ client } as never, { company_id: company.id, ...input } as never);
    return { puts, out: out as { data: { updated_fields: string[] } } };
  };

  it('sends the one field, so a change stored in between stays', async () => {
    const { puts, out } = await update({ phone: '+358 2' });
    expect(puts).toEqual([{ path: `/v1/companies/${company.id}`, body: { phone: '+358 2' } }]);
    expect(out.data.updated_fields).toEqual(['phone']);
  });

  it('sends a name, an emptied field and a description with what the caller said of it', async () => {
    const { puts } = await update({ name: 'Alice New Oy', iban: '', description: 'Salon', ai_provenance_id: 'prov-1' });
    expect(puts[0]!.body).toEqual({ name: 'Alice New Oy', iban: '', description: 'Salon', ai_provenance_id: 'prov-1' });
  });
});

describe('the owner\'s pages hear of an agent\'s write', () => {
  type Handler = (input: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>;
  const heard: { event: ChangeEvent; stored: Promise<CompanyRecord[]> }[] = [];
  const tools = new Map<string, Handler>();
  beforeAll(() => {
    onChangeEvent(event => { if (event.domain === 'companies') heard.push({ event, stored: storage.listCompanies({ ownerGhii: OWNER, limit: 500 }) }); });
    const mcp = { registerTool: (name: string, _def: unknown, h: Handler) => { tools.set(name, h); } };
    const gaii = `claude#${OWNER}`, scopes = ['company:read', 'company:write'];
    registerCompanyTools(mcp as never, storage, config, () => gaii, scopes, () => agentSessionCaller(gaii, 'alice', scopes, NODE, storage));
  });
  beforeEach(() => { heard.length = 0; });
  const call = async (name: string, input: Record<string, unknown>) => {
    const out = await tools.get(name)!(input);
    expect(out.isError, out.content[0]!.text).toBeFalsy();
  };
  const last = async () => {
    const h = heard.at(-1);
    expect(h, 'nothing was told').toBeDefined();
    expect(h!.event.ownerGaii).toBe(OWNER);
    return h!.stored;
  };

  it('of a new company and a change, when they can be read', async () => {
    const slug = `new-${randomUUID().slice(0, 8)}`;
    await call('aimeat_company_create', { name: 'New Oy', slug });
    expect((await last()).map(c => c.slug)).toContain(slug);
    heard.length = 0;
    await call('aimeat_company_update', { company_id: company.id, phone: '+358 9' });
    expect((await last()).find(c => c.id === company.id)!.phone).toBe('+358 9');
  });

  it('of the front page and the company page', async () => {
    await call('aimeat_company_front_page', { company_id: company.id, kind: 'none' });
    expect((await last()).map(c => c.id)).toContain(company.id);
    heard.length = 0;
    await call('aimeat_company_portfolio_publish', { company_id: company.id, html: '<h1>Alice</h1>' });
    expect((await last()).map(c => c.id)).toContain(company.id);
  });

  it('and hear nothing of a write that was refused', async () => {
    const out = await tools.get('aimeat_company_update')!({ company_id: 'co-absent', phone: '1' });
    expect(out.isError).toBe(true);
    expect(heard).toEqual([]);
  });
});

describe('a company page and the account\'s file quota', () => {
  const small = () => ({ ...config, storageQuotaMb: 0.01, portfolioMaxSizeKb: 512 }) as AimeatConfig;
  const page = (kb: number) => `<h1>x</h1>${'a'.repeat(kb * 1024)}`;
  const stored = async () => (await storage.getStorageFile(OWNER, companyPortfolioKey(company.id)))?.size ?? 0;

  it('a page that does not fit is refused and the earlier one stays; one that is not larger passes', async () => {
    await publishCompanyPortfolio(config, storage, OWNER, company.id, page(8));
    const before = await stored();
    await expect(publishCompanyPortfolio(small(), storage, OWNER, company.id, page(40))).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED', statusCode: 413 });
    expect(await stored()).toBe(before);
    await publishCompanyPortfolio(small(), storage, OWNER, company.id, page(7));
    expect(await stored()).toBeLessThan(before);
  });
});

describe('the account export', () => {
  it('has a company\'s checks, signatories and e-invoice account id, and never the key', async () => {
    const at = '2026-12-01T00:00:00.000Z';
    await storage.setCompanyVerification(company.id, {
      verification: { businessId: { source: 'ytj', value: '0112038-9', state: 'verified', checkedAt: at, attemptedAt: at, registeredName: 'Alice Oy' } },
      signatories: { list: [{ id: 's1', name: 'Alice Signer', role: null, rule: 'alone', account: null, proposedBy: null, source: { kind: 'trade-register-extract', storageKey: 'x.pdf', sha256: 'aa', extractDate: null }, confirmedBy: OWNER, confirmedAt: at }], proposal: null },
    });
    await storage.setCompanyEinvoiceAccount(company.id, { accountId: 'acc-1', keyEnc: 'SEALED-KEY' });
    const rows = (await exportAccountRecords(storage, OWNER, [OWNER], 'alice')).companies as unknown as Record<string, unknown>[];
    const mine = rows.find(c => c.id === company.id)!;
    expect(mine).toMatchObject({
      name: 'Alice Oy', smtp: null, einvoice_account_id: 'acc-1',
      verification: { businessId: { registeredName: 'Alice Oy' } }, signatories: { list: [{ name: 'Alice Signer' }] },
    });
    expect(JSON.stringify(rows)).not.toContain('SEALED-KEY');
  });
});
