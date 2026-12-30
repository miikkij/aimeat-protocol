/**
 * @file test/unit/aml-review-note-scope.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads the note of a review in the anti-money-laundering section
 *   (services/aml/internal/findings.ts), on real storage.
 *   REFUSED: a review the operator wrote on the node's document is shown in an account's own report
 *   without its note and without the reviewer's name.
 *   KEPT: the node's decision still decides the finding for every reader; the operator reads the whole
 *   review; the managers of an organism read the reviews of their own organism whole.
 * @usage cd aimeat && pnpm exec vitest run test/unit/aml-review-note-scope.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { buildAmlSection } from '../../src/services/aml/report.js';
import { writeDoc } from '../../src/services/compliance-record/docs.js';
import type { ComplianceDocs } from '../../src/services/compliance-record/docs-schemas.js';
import { kycFixture, NODE, type KycFixture } from '../helpers/kyc-fixture.js';

type AmlItem = ComplianceDocs['aml']['items'][number];
const decl = { id: 'd1', type: 'declaration', legalName: 'Alice Books Ltd', businessId: '1234567-8', sector: 'accounting', complianceOfficer: 'alice', scope: 'Bookkeeping' } as AmlItem;
const review = (id: string, note: string): AmlItem => ({ id, type: 'review', decision: 'dismissed', note } as AmlItem);
const NOTE = 'we ask the supervisor about this in January';

const sectionOf = (f: KycFixture, name?: string) =>
  buildAmlSection({ storage: f.storage, config: f.config }, name ? { ownerGhii: `${name}@${NODE}` } : {});

describe('the operator\'s review of a finding', () => {
  it('REFUSED: an account\'s own report has the decision, and neither the note nor the reviewer', async () => {
    const f = await kycFixture();
    await writeDoc(f.storage, NODE, 'aml', { kind: 'organism', organismId: f.org }, { items: [decl] }, `alice@${NODE}`);
    await writeDoc(f.storage, NODE, 'aml', { kind: 'node' }, { items: [review('payers_not_screened', NOTE), review(`roles_incomplete:${f.org}`, NOTE)] }, `erin@${NODE}`);
    for (const name of ['mallory', 'alice']) {
      const section = await sectionOf(f, name);
      const finding = section.findings.find(x => x.id === 'payers_not_screened')!;
      expect(finding.source).toBe('human');
      expect(finding.review?.decision).toBe('dismissed');
      expect(JSON.stringify(section)).not.toContain(NOTE);
      expect(JSON.stringify(section)).not.toContain(`erin@${NODE}`);
    }
    // The node's decision on the organism's own finding reaches the people who manage it.
    const own = (await sectionOf(f, 'alice')).findings.find(x => x.id === `roles_incomplete:${f.org}`)!;
    expect(own.review?.decision).toBe('dismissed');
  });

  it('KEPT: the operator reads the note, the reviewer and the date', async () => {
    const f = await kycFixture();
    await writeDoc(f.storage, NODE, 'aml', { kind: 'node' }, { items: [review('payers_not_screened', NOTE)] }, `erin@${NODE}`);
    const finding = (await sectionOf(f)).findings.find(x => x.id === 'payers_not_screened')!;
    expect(finding.review).toMatchObject({ decision: 'dismissed', note: NOTE, by: `erin@${NODE}` });
    expect(finding.review?.at).toBeTruthy();
  });
});

describe('an organism\'s own review', () => {
  it('KEPT: its managers read the note and the reviewer in their own report', async () => {
    const f = await kycFixture();
    await writeDoc(f.storage, NODE, 'aml', { kind: 'organism', organismId: f.org }, { items: [decl, review(`roles_incomplete:${f.org}`, 'the deputy starts in May')] }, `alice@${NODE}`);
    const finding = (await sectionOf(f, 'alice')).findings.find(x => x.id === `roles_incomplete:${f.org}`)!;
    expect(finding.review).toMatchObject({ decision: 'dismissed', note: 'the deputy starts in May', by: `alice@${NODE}` });
  });
});
