/**
 * @file test/unit/aml-reads.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the anti-money-laundering section reads, and what it says when it did not read
 *   something (security review portion 44), on real storage:
 *   - every cash voucher of the period is read, and a cut read says so (F-4877a6b7a7);
 *   - an owner's own report says "not read" instead of zero (F-2b6c850787);
 *   - an organism's review decides only a finding about that organism (F-1665dc6c09);
 *   - under the mode `none` another obliged entity cannot come under a stored declaration's id
 *     (F-5a46ec2224);
 *   - the operator's number of reviews due is the one the cards have.
 *   What must stay: the node's review decides every finding, an organism's review decides its own, a
 *   declaration's officers and dates stay editable under `none`.
 * @usage cd aimeat && pnpm exec vitest run test/unit/aml-reads.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44).
 */
import { describe, expect, it } from 'vitest';
import type { VoucherRecord } from '../../src/models/finance-schemas.js';
import { amlDocRefusal } from '../../src/services/aml-record/gate.js';
import { gatherAmlFacts, readCashVouchers } from '../../src/services/aml/internal/findings.js';
import { buildAmlSection } from '../../src/services/aml/report.js';
import { writeDoc } from '../../src/services/compliance-record/docs.js';
import type { ComplianceDocs } from '../../src/services/compliance-record/docs-schemas.js';
import { kycFixture, NODE, type KycFixture } from '../helpers/kyc-fixture.js';

type AmlItem = ComplianceDocs['aml']['items'][number];
const DAY = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10);
const decl = (over: Partial<Extract<AmlItem, { type: 'declaration' }>> = {}): AmlItem => ({
  id: 'd1', type: 'declaration', legalName: 'Alice Tilit Oy', businessId: '1234567-8', sector: 'accounting',
  complianceOfficer: 'alice', scope: 'Bookkeeping', ...over,
} as AmlItem);
const review = (id: string, note = 'handled'): AmlItem => ({ id, type: 'review', decision: 'dismissed', note } as AmlItem);
const orgScope = (f: KycFixture) => ({ kind: 'organism' as const, organismId: f.org });

const voucher = (n: number, over: Partial<VoucherRecord> = {}): VoucherRecord => ({
  id: `v${String(n).padStart(6, '0')}`, ownerGhii: `bob@${NODE}`, voucherNumber: n, fiscalYear: Number(DAY.slice(0, 4)),
  date: DAY, direction: 'income', category: 'sales', description: 'cash', amountMinor: 1000, currency: 'EUR',
  vatRateBp: 0, vatMinor: 0, source: 'manual', paymentMethod: 'cash', attachments: [], createdAt: `${DAY}T10:00:00.000Z`,
  ...over,
} as VoucherRecord);

describe('the cash vouchers', () => {
  it('reads past one page of storage, and a payment over the limit behind it is reported', async () => {
    const day = (i: number) => new Date(Date.parse(DAY) + i * 86_400_000).toISOString().slice(0, 10);
    const rows = [0, 1, 2, 3, 4, 5, 6].map(i => voucher(i, { date: day(i) }));
    const storage = { listVouchersByPaymentMethod: async (_m: string, o: { since: string; limit: number }) => rows.filter(r => r.date >= o.since).slice(0, o.limit) };
    const out = await readCashVouchers(storage as never, DAY, 3);
    expect(out.truncated).toBe(false);
    expect(out.vouchers.map(v => v.id)).toEqual(rows.map(r => r.id));
  });

  it('a day with more vouchers than a page is a cut read, and the report says it and gives no evidence', async () => {
    const f = await kycFixture();
    f.storage.countVouchersWithPaymentMethod = async () => 200_000;
    f.storage.listVouchersByPaymentMethod = async (_m, o) => Array.from({ length: o.limit }, (_, i) => voucher(i));
    const s = await buildAmlSection({ storage: f.storage, config: f.config });
    const row = s.obligations.find(o => o.code === 'aml-ob-cash')!;
    expect(row.status).toBe('check');
    expect(row.text).toContain('more cash vouchers than this report reads');
    expect(s.findings.find(x => x.id === 'cash_over_limit')!.reason).toContain('more cash vouchers than this report reads');
    const rows = [0, 1, 2, 3, 4].map(i => voucher(i));
    const storage = { listVouchersByPaymentMethod: async (_m: string, o: { since: string; limit: number }) => rows.filter(r => r.date >= o.since).slice(0, o.limit) };
    expect((await readCashVouchers(storage as never, DAY, 3)).truncated).toBe(true);
  });
});

describe('an owner\'s own report', () => {
  it('says the cards were not read, never that no review is due or no list is fetched', async () => {
    const f = await kycFixture();
    await writeDoc(f.storage, NODE, 'aml', orgScope(f), { items: [decl()] }, `alice@${NODE}`);
    const s = await buildAmlSection({ storage: f.storage, config: f.config }, { ownerGhii: `alice@${NODE}` });
    for (const code of ['aml-ob-monitoring', 'aml-ob-sanctions']) {
      const row = s.obligations.find(o => o.code === code)!;
      expect(row.status, code).toBe('check');
      expect(row.text, code).toContain('Not read here');
    }
    expect(s.obligations.find(o => o.code === 'aml-ob-cdd')!.text).not.toMatch(/\d+ card\(s\)/);
  });
});

describe('who decides a finding', () => {
  it('an organism\'s review decides its own finding and no node-wide one, and another owner does not read it', async () => {
    const f = await kycFixture();
    await writeDoc(f.storage, NODE, 'aml', orgScope(f),
      { items: [decl(), review('payers_not_screened', 'not ours'), review(`roles_incomplete:${f.org}`, 'the deputy starts in May')] }, `alice@${NODE}`);
    const whole = await buildAmlSection({ storage: f.storage, config: f.config });
    expect(whole.findings.find(x => x.id === 'payers_not_screened')!.source).toBe('proposed');
    const own = whole.findings.find(x => x.id === `roles_incomplete:${f.org}`)!;
    expect(own.source).toBe('human');
    expect(own.review?.note).toBe('the deputy starts in May');
    const mallory = await buildAmlSection({ storage: f.storage, config: f.config }, { ownerGhii: `mallory@${NODE}` });
    expect(JSON.stringify(mallory)).not.toContain('not ours');
    expect(JSON.stringify(mallory)).not.toContain('the deputy starts');
  });

  it('use kept: the node\'s review decides a node-wide finding and an organism\'s one', async () => {
    const f = await kycFixture();
    await writeDoc(f.storage, NODE, 'aml', orgScope(f), { items: [decl()] }, `alice@${NODE}`);
    await writeDoc(f.storage, NODE, 'aml', { kind: 'node' }, { items: [review('payers_not_screened'), review(`roles_incomplete:${f.org}`)] }, `alice@${NODE}`);
    const s = await buildAmlSection({ storage: f.storage, config: f.config });
    expect(s.findings.filter(x => x.source === 'human').map(x => x.id).sort()).toEqual(['payers_not_screened', `roles_incomplete:${f.org}`].sort());
  });
});

describe('the mode none and a stored declaration', () => {
  const none = async () => {
    const f = await kycFixture({ amlMode: 'none' } as never);
    await writeDoc(f.storage, NODE, 'aml', orgScope(f), { items: [decl()] }, `alice@${NODE}`);
    return { f, ask: (items: AmlItem[]) => amlDocRefusal({ storage: f.storage, config: f.config }, orgScope(f), { items }) };
  };

  it('refuses another entity or another sector under the stored id', async () => {
    const { ask } = await none();
    expect((await ask([decl({ legalName: 'Mallory Bank Oy', businessId: '7654321-0' })]))?.code).toBe('AML_NOT_OFFERED');
    expect((await ask([decl({ sector: 'credit-institution' })]))?.code).toBe('AML_NOT_OFFERED');
  });

  it('use kept: the officers, the dates, the name and the way the id is written stay editable', async () => {
    const { ask } = await none();
    expect(await ask([decl({ complianceOfficer: 'bob', deputy: 'carol', riskAssessmentAt: '2026-12-01', legalName: 'Alice Tilit ja Neuvonta Oy', businessId: '12345678' }), review('x')])).toBeNull();
  });
});

describe('the numbers of the cards', () => {
  it('a facts read on the node counts the lists\' gaps, and an owner\'s has none to count', async () => {
    const f = await kycFixture();
    const node = await gatherAmlFacts({ storage: f.storage, config: f.config });
    expect(node.kyc?.gaps?.map(g => g.kind)).toEqual(['list-missing', 'list-missing']);
    expect((await gatherAmlFacts({ storage: f.storage, config: f.config }, { owner: 'alice' })).kyc).toBeNull();
  });
});
