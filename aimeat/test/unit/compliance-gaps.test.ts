/**
 * @file compliance-gaps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The difference between what the node recorded and what the operator wrote down —
 *   the one number BR-02 exists to produce.
 *
 *   WHY A UNIT TEST AND NOT E2E. Producing a usage row from outside the server means a second process
 *   on one SQLite file, and the two connections do not see each other's WAL frames reliably; the
 *   attempt to verify this in a browser measured the harness rather than the feature. The gap
 *   computation is a pure fold over three inputs, so it is tested where it can be tested exactly, by
 *   handing buildComplianceReport a storage that returns the rows a real one would.
 *
 *   THE MATCH IS EXACT, AND THAT IS THE POINT. A model in the ledger counts as documented only when
 *   a use case names the same string. Loosening that would let a near-miss satisfy an entry silently,
 *   and a gap list that under-reports hides work — which is worse than one that asks about something
 *   already covered.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-gaps.test.ts
 * @version-history
 *   2026-12-23 — The stub answers listMemoryMeta (section 13 finds the organisms with customer cards by their
 *     keys, with no value read) with none.
 *   2026-12-23 — The stub answers fileProvenanceIds (the records on stored files) with none.
 *   2026-12-12 — The stub answers listCapabilities (the AI functions the draft reads) with none.
 *   2026-12-08 — The stub answers getAppIdentityByApp (the apps overview's organism) with none.
 *   2026-12-06 — The stub answers the AI Act status's reads (listGHIIs, listOrganisms, listMembers) with none.
 *   2026-11-26 — The stub answers the report's batch reads (getMemoryByKeys, countAppPartiesByApp) and
 *     the share scan's read of the share records (listAllMemoryByKeyShape, none). The setup no longer
 *     matched the report's reads; the source was right.
 *   2026-11-19 — The stub answers the cash voucher reads (none): section 13 reads them for AMLR art. 80. The
 *     setup no longer matched the report's reads; the source was right.
 *   2026-11-19 — The stub lists no memory: section 13 now reads the customer due diligence state.
 *   v1.4.1 — 2026-11-15 — The storage answers countAppParties (none): an app's registered people are
 *     AppParty rows, which the records of processing count. The setup no longer matched the report's reads.
 *   v1.4.0 — 2026-11-01 — The storage answers the consents and organisms the data intermediation
 *     section reads (none); the test setup no longer matched the report's reads, the source was right
 *     (plan doc-mvwxcas3dom3, D7).
 *   v1.3.0 — 2026-10-23 — The storage answers the listing of the records of processing (none), which
 *     the node-wide report now reads (plan doc-mvlftkh9zmc9).
 *   v1.2.0 — 2026-10-16 — The storage answers the workspace share candidates the counts now read (none).
 *   v1.1.0 — 2026-10-03 — A face added without licence data is a finding (the font manager).
 *   v1.0.0 — 2026-08-23 — BR-02. Closes the hole the browser pass exposed: no test drove the
 *     undocumented-model path, which is the headline half of the report.
 */
import { describe, it, expect } from 'vitest';
import { buildComplianceReport } from '../../src/services/compliance-report/report.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const CONFIG = {
  nodeId: 'test-node',
  consentAuditRetentionDays: 90,
  aiProvenance: true,
} as unknown as AimeatConfig;

/** The reads buildComplianceReport makes, and nothing else. */
function storageWith(opts: {
  models?: string[];
  usecases?: unknown[];
  questionnaire?: unknown;
  appsWithGap?: Array<{ ownerName: string; filename: string; gap: string }>;
  /** Faces the operator added (the font manager), as stored under the node's own principal. */
  fonts?: Array<{ family: string; licence: string | null; copyright: string | null }>;
}): Storage {
  const usageRows = (opts.models ?? []).map(model => ({
    date: '2026-08-01', agentGaii: `a#o@test-node`, ownerGhii: 'o@test-node',
    apiKeyScope: 'owner', model, provider: 'x', organismId: '', workspaceId: '',
    promptTokens: 10, completionTokens: 5, costUsd: 0.001, calls: 1, unpricedCalls: 0,
  }));
  const memory: Record<string, unknown> = {};
  if (opts.usecases) memory['compliance.usecases'] = { usecases: opts.usecases };
  if (opts.questionnaire) memory['compliance.questionnaire'] = opts.questionnaire;
  for (const f of opts.fonts ?? []) {
    const slug = f.family.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    memory[`ui.font.${slug}`] = {
      family: f.family, slug, origin: 'added', kind: 'sans-serif', files: [], licence: f.licence, copyright: f.copyright, source: null,
      licenceStatus: f.licence && f.copyright ? 'stated' : 'unknown', addedBy: 'op@test-node', addedAt: '2026-10-03T00:00:00.000Z', updatedAt: '2026-10-03T00:00:00.000Z',
    };
  }

  return {
    listAllMemoryMeta: async (q: { prefix: string }) => ({ items: Object.keys(memory).filter(k => k.startsWith(q.prefix)).map(key => ({ key })) }),
    // The records of processing the report's `processing` half lists (services/compliance-record/docs.ts): none here.
    listAllMemory: async () => ({ items: [], total: 0 }),
    // The parties records the data intermediation section reads by key (services/data-intermediation/internal/findings.ts): none here.
    getMemoryByKeysAnyOwner: async () => [],
    queryUsageDailyAllOwners: async () => usageRows,
    queryUsageDaily: async () => usageRows,
    consentFacets: async () => [],
    // The data intermediation section's owner slice counts the account's consents (services/data-intermediation/internal/findings.ts): none here.
    listConsents: async () => [],
    getOrganism: async () => null,
    // The apps overview names an app's organism (services/compliance-report/internal/apps-overview.ts): none here.
    getAppIdentityByApp: async () => null,
    aiProvenanceFacets: async () => [],
    listAiProvenance: async () => ({ items: [], total: 0 }),
    // The records on stored files the unlabelled count reads (services/workspace/shared-provenance.ts): none here.
    fileProvenanceIds: async () => [],
    // The share candidates the counts add (services/workspace/shared-provenance.ts sharePublicInScope): none here.
    workspaceProvenanceLinks: async () => [],
    getAiProvenanceMany: async () => [],
    // The draft also reads every AI function (ai-functions/register-feed.ts); these cases have none.
    listCapabilities: async () => ({ capabilities: [], total: 0 }),
    listApps: async () => ({
      apps: (opts.appsWithGap ?? []).map(a => ({
        ownerName: a.ownerName, filename: a.filename,
        manifest: { aiPosture: { gap: { code: a.gap }, usesAi: true, generates: ['text'] } },
      })),
    }),
    getMemory: async (_owner: string, key: string) =>
      (key in memory ? { value: memory[key], version: 1, createdAt: '', updatedAt: '' } : null),
    // The report reads every app's compliance documents in one batch (services/compliance/report-reads.ts).
    getMemoryByKeys: async (ownerGaii: string, keys: string[]) =>
      keys.filter(key => key in memory).map(key => ({ ownerGaii, key, value: memory[key], version: 1, createdAt: '', updatedAt: '' })),
    // The share scan starts from the stored share records (services/workspace/shared-provenance.ts): none here.
    listAllMemoryByKeyShape: async () => [],
    // The people registered to an app are table rows since 2026-11-15: none here.
    countAppParties: async () => 0,
    countAppPartiesByApp: async () => ({}),
    // Section 13 reads the customer due diligence state (services/kyc/): no lists and no cards here.
    listMemory: async () => [],
    // The count of open items asks which accounts run the node (services/compliance-report/internal/open-items.ts): none here.
    listOwners: async () => [],
    listMemoryMeta: async () => [],
    // Section 13 reads the cash vouchers across the node (services/aml/internal/cash.ts): none here.
    listVouchersByPaymentMethod: async () => [],
    countVouchersWithPaymentMethod: async () => 0,
    // The AI Act status's AI literacy row counts the people and the teams (services/compliance/ai-act-status.ts): none here.
    listGHIIs: async () => [],
    listOrganisms: async () => [],
    listMembers: async () => [],
  } as unknown as Storage;
}

describe('a model the node ran that no use case names', () => {
  it('is reported as a gap, with the model as its evidence', async () => {
    const report = await buildComplianceReport(storageWith({ models: ['anthropic/claude-opus-5'] }), CONFIG);
    const gaps = report.gaps.filter(g => g.kind === 'undocumented-ai-activity');
    expect(gaps).toHaveLength(1);
    expect(gaps[0].evidence).toEqual({ model: 'anthropic/claude-opus-5' });
    expect(gaps[0].detail).toContain('anthropic/claude-opus-5');
    // And the model reaches the derived half, which is what the tab lists and the CSV exports.
    expect(report.derived.ai_usage.models).toEqual(['anthropic/claude-opus-5']);
    expect(report.derived.ai_usage.calls).toBe(1);
  });

  it('stops being a gap once a use case names it exactly', async () => {
    const storage = storageWith({
      models: ['anthropic/claude-opus-5'],
      usecases: [{ id: 'uc', title: 'Drafting', models: ['anthropic/claude-opus-5'], answers: {} }],
    });
    const report = await buildComplianceReport(storage, CONFIG);
    expect(report.gaps.filter(g => g.kind === 'undocumented-ai-activity')).toHaveLength(0);
  });

  it('is still a gap when the use case names a NEARLY matching model', async () => {
    // The failure this guards is silent: a register entry that looks right, a model that is not the
    // one that ran, and a report that says everything is written down.
    const storage = storageWith({
      models: ['anthropic/claude-opus-5'],
      usecases: [{ id: 'uc', title: 'Drafting', models: ['anthropic/claude-opus-4'], answers: {} }],
    });
    const report = await buildComplianceReport(storage, CONFIG);
    expect(report.gaps.filter(g => g.kind === 'undocumented-ai-activity')).toHaveLength(1);
  });

  it('reports every distinct model, not only the first', async () => {
    const storage = storageWith({ models: ['a/one', 'b/two', 'a/one'] });
    const report = await buildComplianceReport(storage, CONFIG);
    expect(report.gaps.filter(g => g.kind === 'undocumented-ai-activity')).toHaveLength(2);
    expect(report.derived.ai_usage.models).toEqual(['a/one', 'b/two']);
  });
});

describe('an app that says it generates content while the publish check found a gap', () => {
  it('is reported, and says whether it is in the register at all', async () => {
    const storage = storageWith({
      appsWithGap: [{ ownerName: 'alice', filename: 'news.html', gap: 'no-disclosure' }],
    });
    const report = await buildComplianceReport(storage, CONFIG);
    const gaps = report.gaps.filter(g => g.kind === 'app-declares-generation-with-gap');
    expect(gaps).toHaveLength(1);
    expect(gaps[0].evidence).toMatchObject({ app: 'alice/news.html', in_register: false });
  });
});

describe('a face the operator added without licence data', () => {
  it('is a finding in the node-wide report, and a face with both is not', async () => {
    const report = await buildComplianceReport(storageWith({ fonts: [
      { family: 'Quiet Grotesk', licence: null, copyright: null },
      { family: 'Space Mono', licence: 'OFL-1.1', copyright: '© 2016 Google Inc.' },
      { family: 'Half Told', licence: 'OFL-1.1', copyright: null },
    ] }), CONFIG);
    const gaps = report.gaps.filter(g => g.kind === 'font-licence-unknown');
    expect(gaps.map(g => g.evidence?.family).sort()).toEqual(['Half Told', 'Quiet Grotesk']);
    expect(gaps.find(g => g.evidence?.family === 'Half Told')?.detail).toContain('a copyright holder');
  });

  it('is not in an owner\'s own slice, which operates nothing', async () => {
    const report = await buildComplianceReport(storageWith({ fonts: [{ family: 'Quiet Grotesk', licence: null, copyright: null }] }), CONFIG, { ownerGhii: 'o@test-node' });
    expect(report.gaps.some(g => g.kind === 'font-licence-unknown')).toBe(false);
  });
});

describe('what the report says it does not cover', () => {
  it('is never empty, and names the absent-record rule and the retention window', async () => {
    const report = await buildComplianceReport(storageWith({}), CONFIG);
    expect(report.not_covered.length).toBeGreaterThanOrEqual(5);
    const joined = report.not_covered.map(l => l.text).join(' ').toLowerCase();
    expect(joined).toMatch(/unstated|no record/);
    expect(joined).toContain('90 days');
  });

  it('says so plainly when provenance recording is off, rather than showing a clean zero', async () => {
    const off = { ...CONFIG, aiProvenance: false } as AimeatConfig;
    const report = await buildComplianceReport(storageWith({}), off);
    expect(report.not_covered.map(l => l.text).join(' ')).toContain('OFF');
    expect(report.not_covered.map(l => l.code)).toContain('provenance-off');
  });

  it('carries a code on every limit, so a surface can say it in the reader\'s language', async () => {
    // The first version was English prose only. It was derived and honest and it could not be
    // translated, which on the one list a reader must read made it the part they skipped.
    const report = await buildComplianceReport(storageWith({}), CONFIG);
    for (const limit of report.not_covered) {
      expect(limit.code, `a limit with no code: ${limit.text}`).toBeTruthy();
      expect(limit.text, `a limit with no fallback text: ${limit.code}`).toBeTruthy();
    }
    const codes = report.not_covered.map(l => l.code);
    expect(new Set(codes).size, 'two limits share a code, so one would render as the other').toBe(codes.length);
    // The two that interpolate a number have to supply it, or the sentence renders with {days} in it.
    for (const limit of report.not_covered.filter(l => ['consent-retention', 'usage-window'].includes(l.code))) {
      expect(typeof limit.days, `${limit.code} carries no days`).toBe('number');
    }
  });
});
