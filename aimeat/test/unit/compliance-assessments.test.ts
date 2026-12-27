/**
 * @file test/unit/compliance-assessments.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three assessments beside the impact assessment, without a server
 *   (services/compliance-record/assessment-schemas.ts, assessment-gaps.ts):
 *     - a transfer on standard contractual clauses or binding corporate rules with no transfer impact
 *       assessment is a gap, one on an adequacy decision or the Data Privacy Framework is not, and a
 *       TIA that names the register and the country closes it; an open, old or negative TIA is a gap;
 *     - a node processor outside the EEA on SCC needs a TIA naming the processor;
 *     - a register typed anonymised needs an anonymisation assessment; an unrated risk, an open one and
 *       a conclusion that people can still be identified are gaps;
 *     - a high-risk AI use needs a fundamental rights answer; "no" with a reason closes it, "yes" asks
 *       for the assessment and the notice to the authority; a lower class asks nothing;
 *     - the schemas refuse a TIA that names neither register nor processor, an unknown basis, and an
 *       FRIA without its answer; a DPIA entry with no register holds only the FRIA and gets no DPIA gap.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-assessments.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-11 — An open processor TIA is named by the processor's name, not its id.
 *   v1.0.0 — 2026-12-10 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { loadConfig } from '../../src/config.js';
import {
  anonymisationGaps, friaGaps, processorTransferGaps, transferAssessmentGaps,
} from '../../src/services/compliance/assessment-gaps.js';
import { DOC_SCHEMAS, type ComplianceDpia, type ComplianceRegister } from '../../src/services/compliance-record/docs-schemas.js';
import type { ComplianceAnonymisation, ComplianceTia } from '../../src/services/compliance-record/assessment-schemas.js';
import { writeDoc } from '../../src/services/compliance-record/docs.js';
import { scopeGaps } from '../../src/services/compliance/scope-gaps.js';

const NOW = Date.parse('2026-12-10T08:00:00Z');
const AT = { scope: 'organism', organism_id: 'org1' };
const reg = (over: Partial<ComplianceRegister> = {}): ComplianceRegister => ({
  id: 'customers', title: 'Customers', type: 'personal', legalBasis: ['contract'], ...over,
});
const tia = (over: Partial<ComplianceTia> = {}): ComplianceTia => ({
  id: 'tia-us', registerId: 'customers', country: 'US', basis: 'scc', conclusion: 'adequate-with-measures',
  completedAt: '2026-11-01T00:00:00Z', ...over,
});
const kinds = (gaps: Array<{ kind: string }>) => gaps.map(g => g.kind);

describe('transfer impact assessment', () => {
  it('a transfer on SCC or BCR with no TIA is a gap; adequacy and DPF are not', () => {
    const regs = [reg({ transfers: [{ country: 'US', basis: 'scc' }, { country: 'IN', basis: 'bcr' }, { country: 'JP', basis: 'adequacy' }, { country: 'US', basis: 'dpf' }] })];
    const gaps = transferAssessmentGaps(AT, regs, [], NOW);
    expect(kinds(gaps)).toEqual(['tia-missing', 'tia-missing']);
    expect(gaps.map(g => g.evidence.country)).toEqual(['US', 'IN']);
  });

  it('a TIA naming the register and the country closes it, whatever the case of the country', () => {
    const regs = [reg({ transfers: [{ country: 'US', basis: 'scc' }] })];
    expect(transferAssessmentGaps(AT, regs, [tia({ country: 'us' })], NOW)).toEqual([]);
    // Another register's TIA does not.
    expect(kinds(transferAssessmentGaps(AT, regs, [tia({ registerId: 'staff' })], NOW))).toEqual(['tia-missing']);
  });

  it('a register with no personal data asks for no TIA', () => {
    expect(transferAssessmentGaps(AT, [reg({ type: 'none', transfers: [{ country: 'US', basis: 'scc' }] })], [], NOW)).toEqual([]);
  });

  it('an open TIA, an old one and a negative one are gaps', () => {
    expect(kinds(transferAssessmentGaps(AT, [], [tia({ completedAt: undefined })], NOW))).toEqual(['tia-incomplete']);
    expect(kinds(transferAssessmentGaps(AT, [], [tia({ completedAt: '2025-06-01T00:00:00Z' })], NOW))).toEqual(['tia-review-overdue']);
    expect(kinds(transferAssessmentGaps(AT, [], [tia({ completedAt: '2025-06-01T00:00:00Z', reviewedAt: '2026-10-01T00:00:00Z' })], NOW))).toEqual([]);
    expect(kinds(transferAssessmentGaps(AT, [], [tia({ conclusion: 'not-adequate' })], NOW))).toEqual(['tia-not-adequate']);
  });

  it('a node processor outside the EEA on SCC needs a TIA naming the processor', () => {
    const outside = (c: string | undefined) => c === 'US';
    const p = [{ id: 'ai-x', name: 'Model host', country: 'US', transferBasis: 'scc' as const }];
    expect(kinds(processorTransferGaps(p, [], outside))).toEqual(['tia-missing']);
    expect(processorTransferGaps(p, [tia({ registerId: undefined, processorId: 'ai-x' })], outside)).toEqual([]);
    expect(processorTransferGaps([{ ...p[0]!, transferBasis: 'dpf' }], [], outside)).toEqual([]);
    expect(processorTransferGaps([{ ...p[0]!, country: 'FI' }], [], outside)).toEqual([]);
  });

  it('an open TIA of a processor is named by the processor\'s name, not its id', () => {
    const open = tia({ registerId: undefined, processorId: 'ai-x', completedAt: undefined });
    const [gap] = transferAssessmentGaps(AT, [], [open], NOW, new Map([['ai-x', 'Model host']]));
    expect(gap?.evidence.title).toBe('Model host (US)');
    // A processor the list no longer names keeps its id, so the gap still says which one.
    expect(transferAssessmentGaps(AT, [], [open], NOW)[0]?.evidence.title).toBe('ai-x (US)');
  });

  it('the schema refuses a TIA that names neither register nor processor, and an unknown basis', () => {
    expect(DOC_SCHEMAS.tias.safeParse({ items: [tia()] }).success).toBe(true);
    expect(DOC_SCHEMAS.tias.safeParse({ items: [tia({ registerId: undefined })] }).success).toBe(false);
    expect(DOC_SCHEMAS.tias.safeParse({ items: [{ ...tia(), basis: 'adequacy' }] }).success).toBe(false);
  });
});

describe('anonymisation assessment', () => {
  const anon = (over: Partial<ComplianceAnonymisation> = {}): ComplianceAnonymisation => ({
    id: 'an-stats', registerId: 'stats', conclusion: 'anonymous', completedAt: '2026-11-01T00:00:00Z',
    singlingOut: { level: 'low' }, linkability: { level: 'low' }, inference: { level: 'medium' }, ...over,
  });
  const stats = reg({ id: 'stats', title: 'Visit statistics', type: 'anonymised' });

  it('a register typed anonymised with no assessment is a gap; a finished one closes it', () => {
    expect(kinds(anonymisationGaps(AT, [stats], [], NOW))).toEqual(['anonymisation-missing']);
    expect(anonymisationGaps(AT, [stats], [anon()], NOW)).toEqual([]);
    expect(anonymisationGaps(AT, [reg()], [], NOW)).toEqual([]);
  });

  it('an unrated risk and an unfinished assessment are gaps', () => {
    const g = anonymisationGaps(AT, [stats], [anon({ inference: undefined })], NOW);
    expect(kinds(g)).toEqual(['anonymisation-incomplete']);
    expect(g[0]!.evidence.unrated).toEqual(['inference']);
    expect(kinds(anonymisationGaps(AT, [stats], [anon({ completedAt: undefined })], NOW))).toEqual(['anonymisation-incomplete']);
  });

  it('a high risk or a conclusion that people can be identified is a gap while the register still says anonymised', () => {
    expect(kinds(anonymisationGaps(AT, [stats], [anon({ conclusion: 'not-anonymous' })], NOW))).toEqual(['anonymisation-not-anonymous']);
    expect(kinds(anonymisationGaps(AT, [stats], [anon({ linkability: { level: 'high' } })], NOW))).toEqual(['anonymisation-not-anonymous']);
    // The register's type was corrected: the assessment stands as the record, no gap.
    expect(anonymisationGaps(AT, [{ ...stats, type: 'pseudonymised' }], [anon({ conclusion: 'not-anonymous' })], NOW)).toEqual([]);
  });
});

describe('fundamental rights impact assessment', () => {
  const high = { id: 'uc-hire', title: 'CV screening', risk: { class: 'high' } };
  const dpia = (fria: ComplianceDpia['fria']): { at: Record<string, string>; item: ComplianceDpia } =>
    ({ at: { scope: 'node' }, item: { id: 'fria-hire', registerId: '', usecaseId: 'uc-hire', fria } });

  it('a high-risk use with no answer is a gap; a lower class asks nothing', () => {
    expect(kinds(friaGaps([high], []))).toEqual(['fria-unanswered']);
    expect(friaGaps([{ ...high, risk: { class: 'limited' } }], [])).toEqual([]);
  });

  it('"no" with its reason closes it; "yes" asks for the assessment, then the notice', () => {
    expect(friaGaps([high], [dpia({ applies: 'no', notRequiredReason: 'A private employer, no public service.' })])).toEqual([]);
    expect(kinds(friaGaps([high], [dpia({ applies: 'yes' })]))).toEqual(['fria-incomplete']);
    expect(kinds(friaGaps([high], [dpia({ applies: 'yes', completedAt: '2026-12-01T00:00:00Z' })]))).toEqual(['fria-authority-not-notified']);
    expect(friaGaps([high], [dpia({ applies: 'yes', completedAt: '2026-12-01T00:00:00Z', authorityNotifiedAt: '2026-12-02T00:00:00Z' })])).toEqual([]);
  });

  it('the schema takes a DPIA that holds only the FRIA, and refuses an FRIA without its answer', () => {
    expect(DOC_SCHEMAS.dpias.safeParse({ items: [dpia({ applies: 'no' }).item] }).success).toBe(true);
    expect(DOC_SCHEMAS.dpias.safeParse({ items: [{ ...dpia({ applies: 'no' }).item, fria: { deployer: 'public-body' } }] }).success).toBe(false);
  });
});

describe('a scope\'s gaps read the stored assessments', () => {
  const NODE = 'assess-node';
  const scope = { kind: 'organism' as const, organismId: 'orgA' };
  let storage: Storage;
  let config: AimeatConfig;

  beforeAll(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
    await writeDoc(storage, NODE, 'registers', scope, { items: [
      reg({ retentionMonths: 12, reviewedAt: new Date().toISOString(), transfers: [{ country: 'US', basis: 'scc' }] }),
      reg({ id: 'stats', title: 'Visit statistics', type: 'anonymised', reviewedAt: new Date().toISOString() }),
    ] }, 'alice');
    // Only the fundamental rights section: no DPIA gap for it.
    await writeDoc(storage, NODE, 'dpias', scope, { items: [{ id: 'fria-only', registerId: '', usecaseId: 'uc-x', fria: { applies: 'no' } }] }, 'alice');
  });

  it('names the missing TIA and anonymisation assessment, and drops them once written', async () => {
    const before = kinds(await scopeGaps({ storage, config }, scope));
    expect(before).toContain('tia-missing');
    expect(before).toContain('anonymisation-missing');
    expect(before.filter(k => k.startsWith('dpia-'))).toEqual([]);
    await writeDoc(storage, NODE, 'tias', scope, { items: [tia({ completedAt: new Date().toISOString() })] }, 'alice');
    await writeDoc(storage, NODE, 'anonymisations', scope, { items: [{
      id: 'an', registerId: 'stats', conclusion: 'anonymous', completedAt: new Date().toISOString(),
      singlingOut: { level: 'low' }, linkability: { level: 'low' }, inference: { level: 'low' },
    }] }, 'alice');
    const after = kinds(await scopeGaps({ storage, config }, scope));
    expect(after.filter(k => k.startsWith('tia-') || k.startsWith('anonymisation-'))).toEqual([]);
  });

  it('the node scope names an open processor TIA by the processor\'s name', async () => {
    const node = { kind: 'node' as const };
    await writeDoc(storage, NODE, 'processors', node, { items: [{ id: 'model-host', name: 'Model host', service: 'ai', country: 'US', transferBasis: 'scc' }] }, 'alice');
    await writeDoc(storage, NODE, 'tias', node, { items: [tia({ id: 'tia-host', registerId: undefined, processorId: 'model-host', completedAt: undefined })] }, 'alice');
    const open = (await scopeGaps({ storage, config }, node)).find(g => g.kind === 'tia-incomplete');
    expect(open?.evidence?.title).toBe('Model host (US)');
  });
});
