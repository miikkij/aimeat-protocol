/**
 * @file test/unit/paused-account-jobs.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The jobs that act in an account's name with no token leave a read-only and a deactivated
 *   account alone, and take it again when the operator opens it (services/account/paused.ts): an automatic
 *   reply, a living document's pulse, a report subscription, a payment reminder, the weekly fixer of an app,
 *   the monthly answer test, a data product that runs on a source change and an app's automation. Each test
 *   runs the same job on the same data twice: while the account is paused, and after it was opened.
 *
 *   SQLite in memory: the question is asked in the services, the same on both databases.
 *   test/e2e-account-restore-limits.ts runs the first three on PostgreSQL too.
 * @usage cd aimeat && pnpm exec vitest run test/unit/paused-account-jobs.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { people, NODE, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { DirectMessageRecord } from '../../src/storage/interface.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { BEHAVIOUR_SETTINGS_KEY } from '../../src/models/behaviour-schemas.js';
import { VISIBILITY_SETTINGS_KEY } from '../../src/models/visibility-schemas.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../../src/services/message/send.js', () => ({ sendDirectMessage: send }));
const { createTrackedResponse, reconcileTrackedResponses, evaluateTrackedKey, getTrackedResponse } = await import('../../src/services/message/tracked-response.js');
const { scanAllDue } = await import('../../src/services/living/pulse.js');
const { runReportSubscriptions } = await import('../../src/services/reports/subscriptions.js');
const { ensureReminders, listReminders } = await import('../../src/services/payment-reminders/reminders.js');
const { runWeeklyBehaviourFixer } = await import('../../src/services/app/behaviour-fixer.js');
const { runMonthlyAnswerTests } = await import('../../src/services/visibility/answer-test.js');
const { runDataproductOnChange } = await import('../../src/services/dataproduct/scheduled-job.js');
const { DATAPRODUCT_SPEC, dataProductKey } = await import('../../src/services/dataproduct-record/definition.js');
const { runAutomationRecipesForWrite } = await import('../../src/services/ecosystem/automation.js');
const { Scheduler } = await import('../../src/services/scheduler.js');
const { provideNodeService } = await import('../../src/services/node/context.js');

const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE, aiProvenance: false, answerTestEnabled: true };

describe.each(['readOnlyAt', 'disabledAt'] as const)('an account with %s', (state) => {
  let s: TestStorage;
  let p: People;
  beforeAll(() => { setThisNodeId(NODE); });
  beforeEach(async () => {
    s = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage;
    p = await people(s);
    send.mockReset().mockImplementation(async () => ({ ok: true, message: { id: `sent-${randomUUID()}`, status: 'delivered' } }));
  });
  afterAll(async () => { await s.close(); });

  const put = (key: string, value: unknown) => {
    const at = new Date().toISOString();
    return s.setMemory({ key, ownerGaii: p.aliceGhii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  };
  const version = async (key: string) => (await s.getMemory(p.aliceGhii, key))!.version;
  const pause = () => s.updateOwner(p.alice, { [state]: '2026-12-01T00:00:00.000Z' });
  const open = async () => {
    await s.updateOwner(p.alice, { [state]: null } as never);
    expect((await s.getOwner(p.alice))?.[state] ?? null).toBeNull();
  };

  it('sends no automatic reply, and sends it when the account opens', async () => {
    const id = randomUUID();
    await s.createDirectMessage({
      id, ownerGhii: p.aliceGhii, conversationId: 'c', senderGhii: p.bobGhii, recipientGhii: p.aliceGhii, body: 'It broke', status: 'delivered', direction: 'inbound',
      origin: 'local', originNodeId: NODE, createdAt: new Date().toISOString(),
    } as DirectMessageRecord);
    const ctx = { config, storage: s, peers: new Map() };
    const c = await createTrackedResponse(ctx, p.aliceGhii, {
      title: 'The bug', source: { kind: 'message', messageId: id, conversationId: 'c', peerGhii: p.bobGhii, ownerGhii: p.aliceGhii, originNodeId: NODE },
      watch: { key: 'bug.one', condition: { field: 'status', equals: 'done' } }, response: { channel: 'message.reply', mode: 'auto' },
    });
    await put('bug.one', { status: 'done' });
    await pause();
    expect(await reconcileTrackedResponses(ctx)).toEqual({ evaluated: 0 });
    await evaluateTrackedKey(ctx, 'bug.one');
    expect(send).not.toHaveBeenCalled();
    expect((await getTrackedResponse(s, p.aliceGhii, c.id))?.state).toBe('watching');
    await open();
    await reconcileTrackedResponses(ctx);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('leaves a due living document as it is', async () => {
    const key = 'organism.o1.w.ws-1.living.doc1.latest';
    await put(key, { type: 'living-config', title: 'Doc', charter: { cadence: 'hourly' }, template: [], status: {} });
    await pause();
    await scanAllDue(s, config);
    expect(await version(key)).toBe(1);
    await open();
    await scanAllDue(s, config);
    expect(await version(key)).toBeGreaterThan(1);
  });

  it('builds no report', async () => {
    await put('reports.sub.mine', { name: 'Mine', cadence: 'daily', scope: 'own', recipients: 'me', contents: ['value'] });
    const later = new Date(`${new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10)}T12:00:00.000Z`);
    await pause();
    await runReportSubscriptions(s, config, later);
    expect(await version('reports.sub.mine')).toBe(1);
    await open();
    await runReportSubscriptions(s, config, later);
    expect(await version('reports.sub.mine')).toBeGreaterThan(1);
  });

  it('proposes no payment reminder, also when the list is read', async () => {
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    const at = new Date().toISOString();
    const id = randomUUID();
    await s.createInvoice({
      id, ownerGhii: p.aliceGhii, organismId: null, type: 'invoice', creditsInvoiceId: null, status: 'sent', numberSeq: 1, invoiceNumber: '2026-1',
      seller: { name: 'Alice', iban: 'FI2112345600000785', country: 'FI' }, buyer: { name: 'Bob', email: 'bob@example.test' },
      lines: [], currency: 'EUR', totalNetMinor: 10000, totalVatMinor: 2550, totalGrossMinor: 12550, vatBreakdown: [], referenceNumber: '10000141',
      paymentTermsDays: 14, invoiceDate: day(44), dueDate: day(30), deliveryMethod: 'manual', sentAt: at, deliveryStatus: 'pending', operatorMessageId: null,
      finvoiceXmlKey: null, paidAt: null, paidTrackingCode: null, externalRef: null, fiscalYearId: null, notes: null, createdAt: at, updatedAt: at,
    } as InvoiceRecord);
    await pause();
    const out = await ensureReminders({ config, storage: s }, p.aliceGhii);
    expect(out).toMatchObject({ proposed: [], sent: [] });
    expect(out.unpaid.map(i => i.id)).toEqual([id]);
    expect((await listReminders({ config, storage: s }, p.aliceGhii)).reminders).toMatchObject([{ invoice: { id }, reminder: null }]);
    expect(await s.listMemory(p.aliceGhii, { prefix: 'notif.' })).toEqual([]);
    await open();
    expect((await ensureReminders({ config, storage: s }, p.aliceGhii)).proposed).toEqual([id]);
  });

  it('runs neither the weekly fixer nor the monthly answer test', async () => {
    await put(BEHAVIOUR_SETTINGS_KEY, { offApps: [], fixer: true, updatedAt: '' });
    await put(VISIBILITY_SETTINGS_KEY, { answerTest: true });
    await pause();
    expect(await runWeeklyBehaviourFixer(s, config)).toMatchObject({ owners: 0 });
    expect(await runMonthlyAnswerTests(s, config)).toMatchObject({ owners: 0 });
    await open();
    expect(await runWeeklyBehaviourFixer(s, config)).toMatchObject({ owners: 1 });
    expect(await runMonthlyAnswerTests(s, config)).toMatchObject({ owners: 1 });
  });

  it('builds no data product when its source changes', async () => {
    const at = new Date().toISOString();
    const maker = `gone#${p.aliceGhii}`;
    await put(dataProductKey('one'), {
      spec: DATAPRODUCT_SPEC, name: 'one', sources: [{ id: 'A', kind: 'memory', key: 'k' }], combine: { mode: 'tables' }, visibility: 'private',
      schedule: { on: 'change' }, runAs: { createdBy: maker, createdByAgent: true }, definedBy: maker, createdAt: at, updatedAt: at,
    });
    await pause();
    await runDataproductOnChange(s, config, p.aliceGhii, 'one');
    expect(await version(dataProductKey('one'))).toBe(1);
    await open();
    // The maker is gone, so the run is refused: it was started.
    await expect(runDataproductOnChange(s, config, p.aliceGhii, 'one')).rejects.toThrow();
  });

  it('starts no agent by an app\'s automation', async () => {
    provideNodeService('scheduler', new Scheduler(config, s));
    const at = new Date().toISOString();
    await s.upsertAutomationRecipe({
      id: randomUUID(), owner: p.alice, app: 'desk', trigger: { kind: 'data-published', keyGlob: 'desk.*' }, agents: ['star'], organism: null, email: false,
      requireApproval: false, enabled: true, createdAt: at, updatedAt: at,
    });
    const tasks = async () => (await s.listAgentTasks(p.star, { perPage: 50 })).tasks.length;
    await pause();
    await runAutomationRecipesForWrite(s, config, p.aliceGhii, 'desk.stats', p.aliceGhii);
    expect(await tasks()).toBe(0);
    await open();
    await runAutomationRecipesForWrite(s, config, p.aliceGhii, 'desk.stats', p.aliceGhii);
    expect(await tasks()).toBe(1);
  });
});
