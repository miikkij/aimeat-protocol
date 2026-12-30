/**
 * @file test/unit/data-intermediation-review-note-scope.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads the note of a review in the data intermediation section
 *   (services/data-intermediation/internal/findings.ts), on real storage.
 *   REFUSED: a review the operator wrote on the node's document is shown in an account's own report
 *   without its note and without the reviewer's name.
 *   KEPT: the node's decision still decides the finding for every reader; the operator reads the whole
 *   review; the managers of an organism, and an account that reviewed itself, read their own reviews whole.
 * @usage cd aimeat && pnpm exec vitest run test/unit/data-intermediation-review-note-scope.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { buildDataIntermediationSection } from '../../src/services/data-intermediation/report.js';
import { gatherFacts } from '../../src/services/data-intermediation/internal/findings.js';
import { writeDoc } from '../../src/services/compliance-record/docs.js';
import type { IntermediationItem } from '../../src/services/compliance-record/docs-schemas.js';
import { kycFixture, NODE, type KycFixture } from '../helpers/kyc-fixture.js';

const review = (id: string, note: string): IntermediationItem => ({ id, type: 'review', decision: 'dismissed', note } as IntermediationItem);
const NOTE = 'we ask the authority about this in January';
const fixture = () => kycFixture({ ...loadConfig().config, nodeId: NODE });
const sectionOf = (f: KycFixture, name?: string) =>
  buildDataIntermediationSection({ storage: f.storage, config: f.config }, name ? { ownerGhii: `${name}@${NODE}` } : {});
const factsOf = (f: KycFixture, owner?: string) => gatherFacts(f.deps, owner ? { owner } : {});

describe('the operator\'s review of a finding', () => {
  it('REFUSED: an account\'s own report has the decision, and neither the note nor the reviewer', async () => {
    const f = await fixture();
    const own = `open_organism_with_data:${f.org}`;
    await writeDoc(f.storage, NODE, 'intermediation', { kind: 'node' }, { items: [review('data_offering_public', NOTE), review(own, NOTE)] }, `erin@${NODE}`);
    for (const name of ['mallory', 'alice']) {
      const section = await sectionOf(f, name);
      const finding = section.findings.find(x => x.id === 'data_offering_public')!;
      expect(finding.source).toBe('human');
      expect(finding.review?.decision).toBe('dismissed');
      expect(finding.review?.at).toBeTruthy();
      expect(JSON.stringify(section)).not.toContain(NOTE);
      expect(JSON.stringify(section)).not.toContain(`erin@${NODE}`);
    }
    // The node's decision on the organism's own finding reaches the people who manage it.
    expect((await factsOf(f, 'alice')).reviews.get(own)).toMatchObject({ decision: 'dismissed' });
  });

  it('KEPT: the operator reads the note, the reviewer and the date', async () => {
    const f = await fixture();
    await writeDoc(f.storage, NODE, 'intermediation', { kind: 'node' }, { items: [review('data_offering_public', NOTE)] }, `erin@${NODE}`);
    const finding = (await sectionOf(f)).findings.find(x => x.id === 'data_offering_public')!;
    expect(finding.review).toMatchObject({ decision: 'dismissed', note: NOTE, by: `erin@${NODE}` });
    expect(finding.review?.at).toBeTruthy();
  });
});

describe('an organism\'s own review', () => {
  it('KEPT: its manager reads the note and the reviewer; it is in no other account\'s report', async () => {
    const f = await fixture();
    const id = `open_organism_with_data:${f.org}`;
    await writeDoc(f.storage, NODE, 'intermediation', { kind: 'organism', organismId: f.org }, { items: [review(id, 'members are vetted')] }, `alice@${NODE}`);
    expect(JSON.stringify(await sectionOf(f, 'mallory'))).not.toContain('members are vetted');
    expect((await factsOf(f, 'alice')).reviews.get(id)).toMatchObject({ note: 'members are vetted', updatedBy: `alice@${NODE}` });
    expect((await factsOf(f)).reviews.get(id)).toMatchObject({ note: 'members are vetted' });
  });

  it('KEPT: an account\'s own review of its own finding is in its report whole', async () => {
    const f = await fixture();
    const id = 'person_party_contact:alice';
    await writeDoc(f.storage, NODE, 'intermediation', { kind: 'organism', organismId: f.org }, { items: [review(id, 'in our register')] }, 'alice');
    expect((await factsOf(f, 'alice')).reviews.get(id)).toMatchObject({ note: 'in our register', updatedBy: 'alice' });
  });
});
