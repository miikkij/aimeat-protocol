/**
 * @file compliance-open-items-count.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The number of the operator's compliance report (services/compliance-report/internal/open-items.ts),
 *   and the one line that replaces a gap per container when classification is off.
 *
 *   The first half counts by hand-made gaps. The second half builds the whole report from a store
 *   with an operator's app and another account's app that lack the same things, so a gap whose
 *   evidence stops naming its app is caught here and not on the page.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-open-items-count.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial. The count's own cases moved here from compliance-tab-gaps.test.ts.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { appDataMapKey } from '../../src/services/data-map-record/data-map-types.js';
import { buildComplianceReport, type ComplianceReport } from '../../src/services/compliance-report/report.js';
import { countOpenItems } from '../../src/services/compliance-report/internal/open-items.js';
import { writeDoc } from '../../src/services/compliance-record/docs.js';
import { OWNER_POLICY_KEY } from '../../src/services/classification/policy.js';

const NODE = 'test-node';
const AT = new Date().toISOString();

describe('countOpenItems', () => {
  const AI = [
    { kind: 'app-uses-ai-not-in-register', evidence: { app: 'alice/shop.html' } },
    { kind: 'undocumented-ai-activity', evidence: { model: 'm/one' } },
    { kind: 'unlabelled-public-content', evidence: { count: 360 } },
  ];
  const RECORDS = [
    { kind: 'app-personal-data-without-register', evidence: { scope: 'app', owner: 'alice', app: 'shop.html' } },
    { kind: 'app-register-without-privacy-notice', evidence: { scope: 'app', owner: 'alice', app: 'shop.html' } },
    { kind: 'app-personal-data-unstated', evidence: { scope: 'app', owner: 'bob', app: 'notes.html' } },
    { kind: 'processor-without-dpa', evidence: { scope: 'node', processor: 'p1' } },
  ];
  const drafts = { total: 3, app: 2, app_refs: ['alice/shop.html', 'carol/cal.html'] };

  it('counts an app named by several gaps and a draft once, and everything else once each', () => {
    // apps: alice/shop, bob/notes, carol/cal; others: model, unlabelled, processor, node draft; aml 2.
    const all = countOpenItems({ aiGaps: AI, recordGaps: RECORDS, drafts, aml: 2 }, new Set(['alice', 'bob', 'carol']));
    expect(all).toMatchObject({ total: 9, apps: 3, records: 4, drafts: 3, waiting_on_makers: { total: 0, apps: [] } });
    // The kinds behind the total, the biggest first (the mailed report lists them).
    expect(all.kinds.slice(0, 2)).toEqual([{ kind: 'register-draft', count: 3 }, { kind: 'aml-finding', count: 2 }]);
    expect(all.kinds.map(k => k.kind)).toContain('processor-without-dpa');
  });

  it('counts the apps of accounts that do not run the node apart, each once', () => {
    const open = countOpenItems({ aiGaps: AI, recordGaps: RECORDS, drafts, aml: 2 }, new Set(['alice']));
    expect(open.total).toBe(7);
    expect(open.apps).toBe(1);
    expect(open.records).toBe(3);
    expect(open.drafts).toBe(2);
    expect(open.waiting_on_makers).toEqual({ total: 2, apps: ['bob/notes', 'carol/cal'] });
  });

  it('puts everything in the total on a node nobody runs yet', () => {
    expect(countOpenItems({ aiGaps: AI, recordGaps: RECORDS, drafts, aml: 0 }, new Set()).waiting_on_makers.total).toBe(0);
  });

  it('files a register entry with open answers under the app it names', () => {
    const entry = (apps?: string[]) => ({ kind: 'unclassified-usecase', evidence: { usecase_id: 'u', unanswered: [], ...(apps ? { apps } : {}) } });
    const open = countOpenItems({ aiGaps: [entry(['alice/shop.html']), entry(['bob/notes.html']), entry()], recordGaps: RECORDS.slice(0, 1), aml: 0 }, new Set(['alice']));
    // alice/shop once for its entry and its records gap, and the entry that names no app.
    expect(open.total).toBe(2);
    expect(open.waiting_on_makers.apps).toEqual(['bob/notes']);
  });

  it('is zero for a report with nothing open', () => {
    expect(countOpenItems({ aiGaps: [], recordGaps: [], aml: 0 }, new Set(['alice'])).total).toBe(0);
  });
});

describe('the node-wide report', () => {
  let storage: Storage;
  let config: AimeatConfig;
  let report: ComplianceReport;

  const personal = {
    what: 'notes.v1', holds: 'notes', kind: 'user-written', usedFor: 'user-returns-to-read', where: 'owner-memory-public', owner: 'person',
    readers: 'anyone', writers: ['the-app-for-the-person'], shape: 'one-record', keptFor: 'until-deleted', lossRisk: 'only-copy', personalData: 'yes', why: '',
  };
  async function app(owner: string, filename: string): Promise<void> {
    const ghii = `${owner}@${NODE}`;
    const data = Buffer.from('<!doctype html><title>x</title>');
    await storage.createApp({
      ownerGaii: ghii, ownerName: owner, filename, versionNumber: 1,
      manifest: { name: filename, description: 'd', version: '1.0.0', author: owner, category: 'tool', tags: [], aiPosture: { usesAi: true, generates: ['text'] } } as never,
      mimeType: 'text/html', size: data.length, data, createdAt: AT,
    });
    await storage.setMemory({
      key: appDataMapKey(filename.replace('.html', '')), ownerGaii: ghii,
      value: { spec: 'aimeat.datamap/2', what: 'an app', usedFor: 'things', form: 'one-person', arrangement: '', machinery: [], leaves: [], held: [personal], elsewhere: [], source: 'declared', at: AT },
      visibility: 'public', tags: ['datamap'], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
    } as unknown as MemoryRecord);
  }

  beforeAll(async () => {
    setThisNodeId(null);
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', classificationMode: 'off' } as AimeatConfig;
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    for (const [name, roles] of [['alice', ['owner', 'operator']], ['bob', ['owner']]] as const) {
      const k = await generateKeyPair();
      await storage.createOwner({ name, displayName: name, publicKey: k.publicKey, roles: [...roles], createdAt: AT } as never);
    }
    await app('alice', 'shop.html');
    await app('bob', 'notes.html');
    // Two registers with a regulated domain in a place where classification is off.
    const register = (id: string, name: string) => ({
      id, title: id, type: 'personal', purpose: 'member', role: 'controller', legalBasis: ['contract'], retentionMonths: 12,
      domains: ['employment'], containers: [{ kind: 'app', app: name }], reviewedAt: AT,
    });
    await writeDoc(storage, NODE, 'registers', { kind: 'app', ownerName: 'alice', app: 'shop.html' }, { items: [register('a', 'shop.html')] } as never, 'alice@test-node');
    await writeDoc(storage, NODE, 'registers', { kind: 'app', ownerName: 'bob', app: 'notes.html' }, { items: [register('b', 'notes.html')] } as never, 'bob@test-node');
    report = await buildComplianceReport(storage, config, { sinceDays: 30 });
  }, 120_000);

  it('names the other account\'s app as waiting for its maker and leaves it out of the total', () => {
    const open = report.open_items!;
    expect(open.waiting_on_makers).toEqual({ total: 1, apps: ['bob/notes'] });
    expect(open.apps).toBe(1);
    const loose = [...report.gaps, ...report.processing!.gaps].filter(g => !JSON.stringify(g.evidence ?? {}).match(/shop|notes/)).length;
    const nodeDrafts = report.processing!.registers.drafts.total - report.processing!.registers.drafts.app;
    expect(open.total).toBe(1 + loose + nodeDrafts + report.aml.totals.proposed);
  });

  it('says once that classification is off, with how many registers it is about', () => {
    expect(report.processing!.gaps.filter(g => g.kind === 'domain-label-below-floor')).toEqual([]);
    const limit = report.not_covered.filter(l => l.code === 'classification-off');
    expect(limit).toHaveLength(1);
    expect(limit[0]!.count).toBe(2);
  });

  it('says nothing of it and lists the container again once its owner switches classification on', async () => {
    const at = AT;
    for (const o of ['alice', 'bob']) {
      await storage.setMemory({ key: OWNER_POLICY_KEY, ownerGaii: `${o}@${NODE}`, value: { enabled: true }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as unknown as MemoryRecord);
    }
    const on = await buildComplianceReport(storage, { ...config, classificationMode: 'all' } as AimeatConfig, { sinceDays: 30 });
    expect(on.not_covered.some(l => l.code === 'classification-off')).toBe(false);
    expect(on.processing!.gaps.some(g => g.kind === 'domain-label-below-floor')).toBe(true);
  });

  it('is not in an owner\'s own slice', async () => {
    const mine = await buildComplianceReport(storage, config, { sinceDays: 30, ownerGhii: `bob@${NODE}` });
    expect(mine.open_items).toBeUndefined();
  });
});
