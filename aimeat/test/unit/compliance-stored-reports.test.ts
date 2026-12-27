/**
 * @file test/unit/compliance-stored-reports.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stored compliance reports: how long each one is kept, what the list says about it,
 *   what the nightly round deletes, and what an erasure leaves of a person in them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-stored-reports.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, item 52.3).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { parseReportRetentionDays } from '../../src/config/data-access.js';
import { DATA_ACCESS_CONFIG_FIELDS } from '../../src/services/config/internal/schema-data-access.js';
import { eraseAccountFromCompliance } from '../../src/services/compliance/account-erasure.js';
import { monthsOwed } from '../../src/services/compliance-report/monthly-job.js';
import { listStoredReports, readStoredReport, reportKeyFor, systemGhiiFor, USECASES_KEY } from '../../src/services/compliance-record/register.js';
import { buildComplianceReport } from '../../src/services/compliance-report/report.js';
import { forgetInStoredReports, runComplianceReportPrune, storeBuiltReport, storedReportsView, withoutPerson } from '../../src/services/compliance/stored-reports.js';
import { complianceStore, ghii, NODE, type ComplianceStore } from './compliance-apps-fixture.js';

const DAY = 86_400_000;
const NOW = new Date('2026-12-25T03:33:00.000Z');
const ago = (days: number): string => new Date(NOW.getTime() - days * DAY).toISOString();
const P = 'erased:0123456789abcdef01234567';

let s: ComplianceStore;
let config: AimeatConfig;

/** Store a report under `id` as if it was made at `at`. */
const stored = (id: string, at: string, value: unknown = { scope: { generated_at: at }, gaps: [] }) => s.storage.setMemory({
  key: reportKeyFor(id), ownerGaii: systemGhiiFor(NODE), value, visibility: 'private', tags: ['compliance', 'report'], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
} as never);
const ids = async (): Promise<string[]> => (await listStoredReports(s.storage, NODE)).map(r => r.id);

beforeEach(async () => {
  s = await complianceStore();
  config = { ...s.config, complianceReportRetentionDays: 1826 };
  await s.person('alice', { roles: ['owner', 'operator'] });
  await s.person('bob');
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('how long a stored report is kept', () => {
  it('five years by default, 0 for no end, and a typing error deletes nothing sooner', () => {
    expect(s.config.complianceReportRetentionDays).toBe(1826);
    expect(['', ' ', 'abc', '12', '-5', '36501', '365.5'].map(v => parseReportRetentionDays(v))).toEqual(Array(7).fill(1826));
    expect(['0', '31', '365', '36500'].map(v => parseReportRetentionDays(v))).toEqual([0, 31, 365, 36_500]);
  });

  it('the setting takes 0 and 31 to 36500 whole days, and says so when it refuses', () => {
    const field = DATA_ACCESS_CONFIG_FIELDS.find(f => f.dotPath === 'compliance.report_retention_days')!;
    expect(field).toMatchObject({ key: 'complianceReportRetentionDays', envVar: 'AIMEAT_COMPLIANCE_REPORT_RETENTION_DAYS', immutable: false });
    expect([0, 31, 1826, 36_500].every(v => field.validate(v))).toBe(true);
    expect([1, 30, 36_501, -1, 31.5, '365', null].some(v => field.validate(v))).toBe(false);
    expect(field.refusal).toContain('31 to 36500');
  });

  it('counts each report from its own date, and the list says when each one goes', async () => {
    await stored('2021-11', ago(1827));
    await stored('2021-12', ago(1800));
    await stored('2026-12-20-0900', ago(5));
    const view = await storedReportsView(s.storage, config, NOW);
    expect(view.reports.map(r => [r.id, r.deleted_after])).toEqual([
      ['2026-12-20-0900', new Date(NOW.getTime() + 1821 * DAY).toISOString()],
      ['2021-12', new Date(NOW.getTime() + 26 * DAY).toISOString()],
      ['2021-11', new Date(NOW.getTime() - DAY).toISOString()],
    ]);
    expect(view.retention).toEqual({
      days: 1826, setting: 'compliance.report_retention_days', due: 1,
      next: { id: '2021-12', deleted_after: new Date(NOW.getTime() + 26 * DAY).toISOString() },
    });
  });

  it('the nightly round deletes what the list called due and nothing else, for good', async () => {
    await stored('2021-11', ago(1827), { secret: 'of bob' });
    await stored('2021-12', ago(1825));
    await stored('2026-12', ago(1));
    expect(await runComplianceReportPrune(config, s.storage, NOW)).toEqual(['2021-11']);
    expect(await ids()).toEqual(['2026-12', '2021-12']);
    expect(await readStoredReport(s.storage, NODE, '2021-11')).toBeNull();
    // Among the deleted records that can be restored for some days, nothing of its content is left.
    await s.storage.restoreMemory(systemGhiiFor(NODE), reportKeyFor('2021-11'));
    expect(await readStoredReport(s.storage, NODE, '2021-11')).toBeNull();
    // The restored empty record is old too, so the next round takes it, and a third finds nothing.
    expect(await runComplianceReportPrune(config, s.storage, NOW)).toEqual(['2021-11']);
    expect(await runComplianceReportPrune(config, s.storage, NOW)).toEqual([]);
  });

  it('with no end, nothing goes and no report has a day', async () => {
    await stored('2001-01', ago(9000));
    const open = { ...config, complianceReportRetentionDays: 0 };
    expect(await runComplianceReportPrune(open, s.storage, NOW)).toEqual([]);
    const view = await storedReportsView(s.storage, open, NOW);
    expect(view.reports[0]!.deleted_after).toBeNull();
    expect(view.retention).toMatchObject({ days: 0, due: 0, next: null });
  });

  it('the shortest time keeps the newest monthly report until the next one, so no month is written twice', async () => {
    const shortest = { ...config, complianceReportRetentionDays: 31 };
    await stored('2026-11', '2026-12-01T04:00:00.000Z');
    await runComplianceReportPrune(shortest, s.storage, new Date('2026-12-31T03:33:00.000Z'));
    expect(monthsOwed('2026-11', (await ids())[0] ?? null)).toEqual([]);
  });
});

describe('an erased person in the stored reports', () => {
  const erase = () => eraseAccountFromCompliance(s.storage, NODE, { name: 'bob', ghii: ghii('bob') }, P);

  it('a real report names the pseudonym where it named the person, and keeps its figures and its date', async () => {
    await s.app('bob', 'crm.html');
    await s.app('alice', 'own.html');
    await s.system(USECASES_KEY, { usecases: [
      { id: 'uc-1', title: 'Drafts of bob', ownerGhii: ghii('bob'), apps: ['bob/crm.html'], callers: [`writer#${ghii('bob')}`], updatedBy: `writer#${ghii('bob')}` },
      { id: 'uc-2', title: 'Hiring', apps: ['alice/own.html'] },
    ] });
    const report = await buildComplianceReport(s.storage, s.config);
    expect(JSON.stringify(report)).toContain('bob');
    await stored('2026-11', ago(24), report);
    const log = await erase();
    expect(log).toContain('compliance_reports:1');

    const kept = await readStoredReport(s.storage, NODE, '2026-11') as typeof report;
    expect(JSON.stringify(kept)).not.toMatch(/\bbob\b/);
    expect(kept.register.usecases.map(u => u.title)).toEqual([`Erased account ${P}`, 'Hiring']);
    expect(kept.register.usecases[0]).toMatchObject({ ownerGhii: P, apps: [`${P}/crm.html`] });
    expect(kept.processing!.apps.map(a => a.app).sort()).toEqual(['alice/own.html', `${P}/crm.html`]);
    expect(kept.scope).toEqual(report.scope);
    expect(kept.gaps.map(g => g.kind)).toEqual(report.gaps.map(g => g.kind));
    expect(kept.open_items!.total).toBe(report.open_items!.total);
    // Its own date stays, so the time it is kept does not start again.
    expect((await listStoredReports(s.storage, NODE))[0]!.generated_at).toBe(ago(24));
  });

  it('every place that holds the bare name takes the pseudonym, and a word that is no account stays', () => {
    const before = {
      processing: { gaps: [
        { kind: 'request-overdue', detail: 'An access request from bob, received 2026-10-01, is past its deadline.', evidence: { scope: 'node', subject: 'bob' } },
        { kind: 'register-container-unconfirmed', detail: `The register "Pay" covers the organism o1. ${ghii('bob')} confirmed it on 2026-10-01 for the data health.`, evidence: { confirmedBy: ghii('bob') } },
      ] },
      aml: { findings: [{ items: [{ owner: 'bob', agents: 2 }, { provider: 'bob', buyer: 'carol' }], review: { by: ghii('bob') } }], declarations: [{ deputy: 'bob' }] },
      data_intermediation: { findings: [{ id: 'person_party_contact:bob', owner: 'bob' }], shared_data: { rows: [{ name: 'bob/prices', owner: 'bob', title: 'Prices bob collected' }] } },
      open_items: { waiting_on_makers: { apps: ['bob/crm', 'bobby/crm'] } },
    };
    const after = withoutPerson(before, { name: 'bob', ghii: ghii('bob') }, P) as typeof before;
    expect(after.processing.gaps[0]).toMatchObject({ detail: `An access request from ${P}, received 2026-10-01, is past its deadline.`, evidence: { subject: P } });
    expect(after.processing.gaps[1]).toMatchObject({ detail: expect.stringContaining(`${P} confirmed it on`), evidence: { confirmedBy: P } });
    expect(after.aml).toEqual({ findings: [{ items: [{ owner: P, agents: 2 }, { provider: P, buyer: 'carol' }], review: { by: P } }], declarations: [{ deputy: P }] });
    expect(after.data_intermediation.findings[0]).toEqual({ id: `person_party_contact:${P}`, owner: P });
    expect(after.data_intermediation.shared_data.rows[0]).toMatchObject({ name: `${P}/prices`, owner: P });
    expect(after.open_items.waiting_on_makers.apps).toEqual([`${P}/crm`, 'bobby/crm']);
  });

  it('the maker of a model that has the name of the account stays', () => {
    const before = {
      derived: { ai_usage: { models: ['openai/gpt-5', 'mistral/large'] } },
      gaps: [{ kind: 'undocumented-ai-activity', detail: 'The model "openai/gpt-5" was used on this node.', evidence: { model: 'openai/gpt-5' } }],
      apps: ['openai/notes.html'],
    };
    expect(withoutPerson(before, { name: 'openai', ghii: ghii('openai') }, P)).toEqual({ ...before, apps: [`${P}/notes.html`] });
  });

  it('a report that does not name the person is not written, and a second erasure changes nothing', async () => {
    await stored('2026-10', ago(50), { gaps: [], note: 'alice' });
    expect(await erase()).toBeNull();
    expect((await s.storage.getMemory(systemGhiiFor(NODE), reportKeyFor('2026-10')))!.version).toBe(1);
    await stored('2026-11', ago(20), { apps: ['bob/crm'] });
    expect(await erase()).toContain('compliance_reports:1');
    expect(await erase()).toBeNull();
  });

  it('a write between the read and the rewrite is not lost', async () => {
    await stored('2026-11', ago(20), { apps: ['bob/crm'], round: 1 });
    const cas = s.storage.setMemoryIfVersion.bind(s.storage);
    vi.spyOn(s.storage, 'setMemoryIfVersion').mockImplementationOnce(async (rec, version) => {
      await stored('2026-11', ago(20), { apps: ['bob/crm'], round: 2 });
      return cas(rec, version);
    });
    expect(await erase()).toContain('compliance_reports:1');
    expect(await readStoredReport(s.storage, NODE, '2026-11')).toEqual({ apps: [`${P}/crm`], round: 2 });
  });

  it('a report that was being built while the account went is built again', async () => {
    let builds = 0;
    const report = await storeBuiltReport(s.storage, NODE, '2026-12-25-0333', async () => {
      const owners = (await s.storage.listOwners()).map(o => o.name).sort();
      if (++builds === 1) {
        await forgetInStoredReports(s.storage, NODE, { name: 'bob', ghii: ghii('bob') }, P);
        await s.storage.deleteOwner('bob');
      }
      return { owners };
    });
    expect(builds).toBe(2);
    expect(report).toEqual({ owners: ['alice'] });
    expect(await readStoredReport(s.storage, NODE, '2026-12-25-0333')).toEqual({ owners: ['alice'] });
  });
});
