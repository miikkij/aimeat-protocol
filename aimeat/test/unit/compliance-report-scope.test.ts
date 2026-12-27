/**
 * @file test/unit/compliance-report-scope.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the compliance report counts and what it shows to whom: whose fundamental rights
 *   assessment answers for a use, which domains get a line, what a past month holds, which stored month
 *   is written, and what an account reads of an entry that names nobody.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-report-scope.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { complianceStore, ghii, NODE, type ComplianceStore } from './compliance-apps-fixture.js';
import { buildComplianceReport, type ComplianceReport } from '../../src/services/compliance-report/report.js';
import { runComplianceMonthlyReport, previousMonth } from '../../src/services/compliance-report/monthly-job.js';
import { effectiveQuestionnaire, listStoredReports, USECASES_KEY, type ComplianceUseCase } from '../../src/services/compliance-record/register.js';
import { writeDoc, type ComplianceScope } from '../../src/services/compliance-record/docs.js';
import { listOwnerNotifications } from '../../src/services/notifications/sweeps.js';

let s: ComplianceStore;
/** The answers that put a use in class high, whatever the question set asks. */
let high: Record<string, unknown>;

const put = (usecases: Array<Partial<ComplianceUseCase>>) => s.system(USECASES_KEY, { usecases });
const highUse = (over: Partial<ComplianceUseCase> = {}): Partial<ComplianceUseCase> => ({ id: 'uc-hiring', title: 'Hiring', answers: high, ...over });
const fria = (scope: ComplianceScope, applies = 'no') => writeDoc(s.storage, NODE, 'dpias', scope, {
  items: [{ id: 'd1', usecaseId: 'uc-hiring', title: 'Assessment', fria: { applies, ...(applies === 'no' ? { notRequiredReason: 'A private employer.' } : {}) } }],
} as never, ghii('bob'));
const kinds = (r: ComplianceReport): string[] => r.gaps.map(g => g.kind).filter(k => k.startsWith('fria'));

beforeEach(async () => {
  s = await complianceStore();
  await s.person('alice', { roles: ['owner', 'operator'] });
  await s.person('bob');
  await s.person('carol');
  const set = await effectiveQuestionnaire(s.storage, NODE);
  high = {};
  for (const q of set.questions) {
    const to = Object.entries(q.implies).find(([, c]) => c === 'high')?.[0]
      ?? (q.type === 'boolean' ? 'false' : q.options!.find(o => !q.implies[o.value])?.value ?? q.options![0]!.value);
    high[q.id] = q.type === 'boolean' ? to === 'true' : to;
  }
});

describe('the fundamental rights assessment of a high-risk use (F-1a1b939882)', () => {
  it('of an unrelated account does not close the gap, and is told apart', async () => {
    await put([highUse()]);
    await fria({ kind: 'app', ownerName: 'bob', app: 'mine.html' });
    const r = await buildComplianceReport(s.storage, s.config);
    expect(r.register.usecases[0]!.risk.class).toBe('high');
    expect(kinds(r)).toEqual(['fria-unanswered']);
    expect(r.gaps.find(g => g.kind === 'fria-unanswered')!.evidence).toMatchObject({ said_elsewhere: { count: 1, places: [{ owner: 'bob', app: 'mine.html', applies: 'no' }] } });
  });

  it.each<[string, ComplianceScope, Partial<ComplianceUseCase>]>([
    ['the node', { kind: 'node' }, {}],
    ['an app the use names', { kind: 'app', ownerName: 'bob', app: 'mine.html' }, { apps: ['bob/mine.html'] }],
    ['an app of the account the use names', { kind: 'app', ownerName: 'bob', app: 'mine.html' }, { ownerGhii: ghii('bob') }],
    ['an app of a person who runs the node', { kind: 'app', ownerName: 'alice', app: 'own.html' }, {}],
  ])('kept by %s closes the gap', async (_name, scope, over) => {
    await put([highUse(over)]);
    await fria(scope);
    expect(kinds(await buildComplianceReport(s.storage, s.config))).toEqual([]);
  });

  it('kept by an organism counts when the account of the use manages it', async () => {
    await s.place('org-1', [['bob', 'creator'], ['carol', 'member']]);
    await fria({ kind: 'organism', organismId: 'org-1' });
    await put([highUse({ ownerGhii: ghii('bob') })]);
    expect(kinds(await buildComplianceReport(s.storage, s.config))).toEqual([]);
    await put([highUse({ ownerGhii: ghii('carol') })]);
    expect(kinds(await buildComplianceReport(s.storage, s.config))).toEqual(['fria-unanswered']);
  });

  it('another account reads that something is said, and not where', async () => {
    await put([highUse()]);
    await fria({ kind: 'app', ownerName: 'bob', app: 'mine.html' });
    const r = await buildComplianceReport(s.storage, s.config, { ownerGhii: ghii('carol') });
    expect(kinds(r)).toEqual(['fria-unanswered']);
    expect(JSON.stringify(r.gaps)).not.toContain('bob');
  });
});

describe('the data domains the report counts (F-3520ff1cad)', () => {
  it('are the ones the node knows, and one line for every other name', async () => {
    const reg = (id: string, domains: string[]) => ({
      id, title: id, type: 'personal', purpose: 'member', role: 'controller', subjects: ['users'], dataCategories: ['notes'],
      retentionText: 'Until removed.', reviewEveryMonths: 12, domains,
    });
    await writeDoc(s.storage, NODE, 'registers', { kind: 'app', ownerName: 'bob', app: 'mine.html' }, {
      items: [reg('a', ['health', 'constructor', '__proto__', 'made-up-1', 'made-up-2']), reg('b', ['health'])],
    } as never, ghii('bob'));
    const r = await buildComplianceReport(s.storage, s.config);
    expect(r.processing!.domains).toEqual({ health: 2, unknown: 1 });
  });
});

describe('a past month (F-8bf679b1cf)', () => {
  it('is counted from its own first day, and the report says what runs on after its last', async () => {
    const month = previousMonth(new Date(Date.now() - 90 * 86_400_000));
    const r = await buildComplianceReport(s.storage, s.config, { month });
    expect(r.derived.ai_transparency.scope.since!.slice(0, 16)).toBe(`${month}-01T00:00`);
    expect(r.not_covered.map(l => l.code)).toContain('period-ended');
    const mine = await buildComplianceReport(s.storage, s.config, { month, ownerGhii: ghii('bob') });
    expect(mine.not_covered.map(l => l.code)).toContain('period-ended');
  });

  it('the last thirty days read as before', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T12:00:00Z') });
    let r: ComplianceReport;
    try { r = await buildComplianceReport(s.storage, s.config, { sinceDays: 30 }); } finally { vi.useRealTimers(); }
    expect(r.not_covered.map(l => l.code)).not.toContain('period-ended');
    expect(r.derived.ai_transparency.scope.since).toBe('2026-11-20T12:00:00.000Z');
  });
});

describe('the monthly job', () => {
  const now = new Date('2026-12-05T04:00:00Z');

  it('never writes over a stored month, however many reports are kept (F-5563219743)', async () => {
    for (let i = 0; i < 520; i++) await s.system(`compliance.report.2025-01-01-${String(Math.floor(i / 60)).padStart(2, '0')}${String(i % 60).padStart(2, '0')}`, { kept: i });
    await s.system('compliance.report.2026-11', { kept: 'as it was' });
    const r = await runComplianceMonthlyReport(s.config, s.storage, now);
    expect(r.written).toEqual([]);
    expect(await s.systemValue('compliance.report.2026-11')).toEqual({ kept: 'as it was' });
    const listed = await listStoredReports(s.storage, NODE);
    expect(listed).toHaveLength(521);
    expect(listed[0]).toMatchObject({ id: '2026-11', kind: 'monthly' });
  });

  it('writes the month that ended and tells the operators whose account is active', async () => {
    await s.person('dave', { roles: ['owner', 'operator'] });
    await s.storage.updateOwner('dave', { disabledAt: now.toISOString() } as never);
    const r = await runComplianceMonthlyReport(s.config, s.storage, now);
    expect(r).toMatchObject({ written: ['2026-11'], notified: 1 });
    const told = async (name: string) => (await listOwnerNotifications(s.storage, ghii(name))).filter(n => n.value.type === 'compliance_report').length;
    expect(await told('alice')).toBe(1);
    expect(await told('dave')).toBe(0);
  });
});

describe('an entry that names no account, in an account\'s own report (F-0c3dcad395)', () => {
  const entry = {
    id: 'uc-shared', title: 'Summaries', purpose: 'Shorter texts', description: 'Internal text', apps: ['bob/mine.html', 'carol/hers.html'],
    models: ['model/unused'], answers: { q: true }, answerNotes: { q: 'the operator\'s note' }, updatedBy: ghii('alice'), updatedAt: '2026-01-01T00:00:00Z',
  };

  it('shows its title, class and purpose, with the reader\'s own apps', async () => {
    await put([entry]);
    const r = await buildComplianceReport(s.storage, s.config, { ownerGhii: ghii('bob') });
    const uc = r.register.usecases[0]!;
    expect(uc).toMatchObject({ id: 'uc-shared', title: 'Summaries', purpose: 'Shorter texts', apps: ['bob/mine.html'] });
    expect(uc.risk.class).toBeTruthy();
    expect(JSON.stringify(r.register.usecases)).not.toMatch(/carol|operator's note|Internal text|alice/);
  });

  it('is whole for the operator, and an entry of the account is whole for the account', async () => {
    await put([entry, { ...entry, id: 'uc-mine', ownerGhii: ghii('bob') }]);
    const node = await buildComplianceReport(s.storage, s.config);
    expect(node.register.usecases[0]).toMatchObject({ apps: entry.apps, answerNotes: entry.answerNotes });
    const mine = await buildComplianceReport(s.storage, s.config, { ownerGhii: ghii('bob') });
    expect(mine.register.usecases.find(u => u.id === 'uc-mine')).toMatchObject({ answerNotes: entry.answerNotes, description: 'Internal text' });
  });
});
