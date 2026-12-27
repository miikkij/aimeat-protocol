/**
 * @file test/unit/compliance-report-mail.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The compliance report by email (services/compliance-report/report-mail.ts and
 *   report-mail-text.ts): a weekly reader gets one mail per week and a monthly one per month, also
 *   after mornings the node was down and when two processes run the job at once; a mail that did not go
 *   out is tried again and says so; the change is counted from the last report the same address got; a
 *   test changes neither; the mail names no app and the attached workbook does; the stop token removes
 *   one address and is in no answer; every text exists in the three languages.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-report-mail.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The names are looked for in the mail without its random stop token.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/services/operator-record/access-audit.js', () => ({ recordOperatorNodeAct: vi.fn() }));
const bells: Array<{ to: string; type: string }> = [];
vi.mock('../../src/services/notify.js', () => ({
  notify: vi.fn(async (_s: unknown, to: string, input: { type: string }) => { bells.push({ to, type: input.type }); return {}; }),
}));
vi.mock('../../src/services/node/context.js', () => ({ nodeContext: () => ({ email: { get enabled() { return mail.enabled; } } }) }));

interface Sent { to: string; subject: string; html: string; text: string; attachments: Array<{ filename: string; content: Buffer }>; headers: Record<string, string> }
const mail = { enabled: true, outcome: 'sent' as string, sent: [] as Sent[] };
vi.mock('../../src/services/mail-gate.js', () => ({
  sendMail: vi.fn(async (_e: unknown, to: { to: string }, m: Omit<Sent, 'to' | 'headers'> & { opts: { headers: Record<string, string> } }) => {
    if (mail.outcome === 'sent') mail.sent.push({ ...m, to: to.to, headers: m.opts.headers });
    return mail.outcome;
  }),
}));

let open = 12;
const report = () => ({
  scope: { node_id: 'node-test', generated_at: '2026-12-28T05:45:00.000Z', period: { from: '2026-11-28T00:00:00.000Z', to: '2026-12-28T00:00:00.000Z' } },
  gaps: [{ kind: 'app-uses-ai-not-in-register', detail: 'alice/shop.html uses AI', evidence: { app: 'alice/shop.html' } }],
  processing: {
    registers: { total: 4 },
    gaps: [{ kind: 'request-overdue', detail: 'One request is late', evidence: { scope: 'node' } }, { kind: 'app-personal-data-unstated', detail: 'bob/notes.html', evidence: { scope: 'app', owner: 'bob', app: 'notes.html' } }],
  },
  register: { usecases: [{ id: 'u1', title: 'Shop helper', purpose: 'Helps', risk: { class: 'minimal' }, models: ['m/one'], apps: ['alice/shop.html'] }] },
  ai_act: { rows: [] },
  not_covered: [],
  open_items: {
    total: open, apps: 1, records: 1, drafts: 0, waiting_on_makers: { total: 1, apps: ['bob/notes'] },
    kinds: [{ kind: 'app-uses-ai-not-in-register', count: 9 }, { kind: 'request-overdue', count: 1 }],
  },
});
vi.mock('../../src/services/compliance-report/report.js', () => ({ buildComplianceReport: vi.fn(async () => report()) }));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { loadConfig } = await import('../../src/config.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');
const { securityOwner } = await import('../../src/services/security-incident.js');
const {
  MAX_RECIPIENTS, REPORT_MAIL_KEY, isDue, nextPeriod, periodStart, recipientOfStopToken, removeReportMailRecipient, reportMailView, runReportMail,
  setReportMailRecipient, stopReportMail, testReportMail,
} = await import('../../src/services/compliance-report/report-mail.js');
const { composeReportMail, kindWords } = await import('../../src/services/compliance-report/report-mail-text.js');
const { createT } = await import('../../src/i18n.js');
const { extractFileText } = await import('../../src/services/file-text/index.js');

const NODE = 'node-test';
const config = { nodeId: NODE, baseUrl: 'https://node.test', siteLinks: { defaultLocale: 'en' } } as unknown as AimeatConfig;
const BY = { operatorGhii: `olga@${NODE}`, principal: `olga@${NODE}` };
const TO = 'dpo@example.test';
let storage: Storage;
let ctx: { storage: Storage; config: AimeatConfig };

/** Wednesday 23 December 2026; the next Monday is the 28th and the next month begins on Friday 1 January. */
const WED = new Date('2026-12-23T10:00:00Z');
const at = (day: string) => new Date(`${day}T05:45:00Z`);
const tokenIn = (m: Sent) => /report-mail-stop\?token=([\w-]+)/.exec(m.text)![1]!;

beforeEach(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as Storage;
  ctx = { storage, config };
  mail.enabled = true; mail.outcome = 'sent'; mail.sent.length = 0; bells.length = 0; open = 12;
  await storage.createOwner({ name: 'olga', displayName: 'olga', publicKey: 'pk', roles: ['owner', 'operator'], createdAt: WED.toISOString() } as never);
});

describe('when a report is due', () => {
  it('a week begins on Monday and a month on its first day, in UTC', () => {
    expect(periodStart('week', WED).toISOString()).toBe('2026-12-21T00:00:00.000Z');
    expect(periodStart('week', new Date('2026-12-27T23:59:00Z')).toISOString()).toBe('2026-12-21T00:00:00.000Z');
    expect(periodStart('week', new Date('2026-12-28T00:00:00Z')).toISOString()).toBe('2026-12-28T00:00:00.000Z');
    expect(periodStart('month', WED).toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(nextPeriod('month', WED).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(nextPeriod('week', WED).toISOString()).toBe('2026-12-28T00:00:00.000Z');
  });

  it('a new address waits for the next period, and a missed morning is made up once', () => {
    const r = { every: 'week' as const, addedAt: WED.toISOString(), lastSentAt: null };
    expect(isDue(r, at('2026-12-27'))).toBe(false);
    expect(isDue(r, at('2026-12-28'))).toBe(true);
    expect(isDue(r, at('2027-01-20'))).toBe(true);
    expect(isDue({ ...r, lastSentAt: at('2027-01-20').toISOString() }, at('2027-01-21'))).toBe(false);
  });
});

describe('the daily run', () => {
  it('sends the weekly report on Monday and the monthly one on the first, once each', async () => {
    await setReportMailRecipient(ctx, BY, { email: ' DPO@Example.test ', every: 'week' }, WED);
    await setReportMailRecipient(ctx, BY, { email: 'board@example.test', every: 'month' }, WED);
    expect(await runReportMail(ctx, at('2026-12-24'))).toEqual({ due: 0, sent: 0, failed: 0 });
    expect(await runReportMail(ctx, at('2026-12-28'))).toEqual({ due: 1, sent: 1, failed: 0 });
    expect(await runReportMail(ctx, at('2026-12-29'))).toEqual({ due: 0, sent: 0, failed: 0 });
    expect(await runReportMail(ctx, at('2027-01-01'))).toEqual({ due: 1, sent: 1, failed: 0 });
    expect(mail.sent.map(m => m.to)).toEqual([TO, 'board@example.test']);
  });

  it('two processes that run it at the same moment send one mail', async () => {
    await setReportMailRecipient(ctx, BY, { email: TO, every: 'week' }, WED);
    const runs = await Promise.all([runReportMail(ctx, at('2026-12-28')), runReportMail(ctx, at('2026-12-28'))]);
    expect(runs.reduce((n, r) => n + r.sent, 0)).toBe(1);
    expect(mail.sent).toHaveLength(1);
  });

  it('says a mail that did not go out and tries again the next morning', async () => {
    await setReportMailRecipient(ctx, BY, { email: TO, every: 'week' }, WED);
    mail.outcome = 'failed';
    expect(await runReportMail(ctx, at('2026-12-28'))).toEqual({ due: 1, sent: 0, failed: 1 });
    const bad = (await reportMailView(ctx, at('2026-12-28'))).recipients[0]!;
    expect(bad.last_sent_at).toBeNull();
    expect(bad.last_error?.why).toBe('failed');
    expect(bad.next_at.slice(0, 10)).toBe('2026-12-29');
    mail.outcome = 'sent';
    expect((await runReportMail(ctx, at('2026-12-29'))).sent).toBe(1);
    const good = (await reportMailView(ctx, at('2026-12-29'))).recipients[0]!;
    expect(good.last_error).toBeNull();
    expect(good.last_open).toBe(12);
    expect(good.next_at.slice(0, 10)).toBe('2027-01-04');
  });

  it('sends nothing and keeps every address due while the node has no mail transport', async () => {
    await setReportMailRecipient(ctx, BY, { email: TO, every: 'week' }, WED);
    mail.enabled = false;
    expect(await runReportMail(ctx, at('2026-12-28'))).toEqual({ due: 1, sent: 0, failed: 0 });
    mail.enabled = true;
    expect((await runReportMail(ctx, at('2026-12-29'))).sent).toBe(1);
  });

  it('counts the change from the last report the same address got', async () => {
    await setReportMailRecipient(ctx, BY, { email: TO, every: 'week' }, WED);
    await runReportMail(ctx, at('2026-12-28'));
    expect(mail.sent[0]!.text).toContain('This is the first report to this address.');
    open = 9;
    await runReportMail(ctx, at('2027-01-04'));
    expect(mail.sent[1]!.text).toContain('3 fewer than in the previous report.');
    await runReportMail(ctx, at('2027-01-11'));
    expect(mail.sent[2]!.text).toContain('As many as in the previous report.');
    open = 10;
    await runReportMail(ctx, at('2027-01-18'));
    expect(mail.sent[3]!.text).toContain('1 more than in the previous report.');
  });
});

describe('the list', () => {
  it('refuses what is no address and a full list, and changes one address without losing the rest', async () => {
    expect(await setReportMailRecipient(ctx, BY, { email: 'nobody' }, WED)).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(await setReportMailRecipient(ctx, BY, { email: 'a@b.test\r\nBcc: c@d.test' }, WED)).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    await setReportMailRecipient(ctx, BY, { email: TO, every: 'week', full: true, lang: 'fi' }, WED);
    const changed = await setReportMailRecipient(ctx, BY, { email: TO, every: 'month' }, WED);
    expect(changed.ok && changed.data.recipients).toMatchObject([{ email: TO, every: 'month', full: true, lang: 'fi' }]);
    for (let i = 1; i < MAX_RECIPIENTS; i++) await setReportMailRecipient(ctx, BY, { email: `r${i}@example.test` }, WED);
    expect(await setReportMailRecipient(ctx, BY, { email: 'one-more@example.test' }, WED)).toMatchObject({ ok: false, status: 409, code: 'LIMIT_REACHED' });
    expect((await setReportMailRecipient(ctx, BY, { email: TO, full: false }, WED)).ok).toBe(true);
  });

  it('removes by address or id, and says when there is nothing to remove', async () => {
    await setReportMailRecipient(ctx, BY, { email: TO }, WED);
    expect(await removeReportMailRecipient(ctx, BY, 'other@example.test')).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect((await removeReportMailRecipient(ctx, BY, TO.toUpperCase())).ok).toBe(true);
    expect((await reportMailView(ctx)).recipients).toEqual([]);
  });

  it('names no operator, so an operator whose account is erased is not left in it', async () => {
    const real = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
    for (const name of ['olga', 'otto']) {
      if (name === 'otto') await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner', 'operator'], createdAt: WED.toISOString() } as never);
      await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, morselBalance: 0, trustScore: 0, createdAt: WED.toISOString(), updatedAt: WED.toISOString() } as never);
    }
    await setReportMailRecipient(ctx, BY, { email: TO, every: 'week' }, WED);
    await eraseOwner(storage, NODE, 'olga', real);
    expect(await storage.getOwner('olga')).toBeNull();
    const left = JSON.stringify((await storage.getMemory(securityOwner(NODE), REPORT_MAIL_KEY))?.value);
    expect(left).toContain(TO);
    expect(left).not.toContain(BY.principal);
  });

  it('never answers a stop token', async () => {
    const r = await setReportMailRecipient(ctx, BY, { email: TO, every: 'week' }, WED);
    await runReportMail(ctx, at('2026-12-28'));
    const token = tokenIn(mail.sent[0]!);
    expect(JSON.stringify([r, await reportMailView(ctx)])).not.toContain(token);
  });
});

describe('a test mail', () => {
  it('goes to an address on the list only, once a minute, and moves no schedule', async () => {
    await setReportMailRecipient(ctx, BY, { email: TO, every: 'week' }, WED);
    expect(await testReportMail(ctx, BY, 'other@example.test', WED)).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await testReportMail(ctx, BY, TO, WED)).toEqual({ ok: true, data: { email: TO, sent: true } });
    expect(mail.sent[0]!.subject).toMatch(/^Test: /);
    expect(await testReportMail(ctx, BY, TO, new Date(WED.getTime() + 5_000))).toMatchObject({ ok: false, status: 429, code: 'TOO_SOON' });
    expect((await reportMailView(ctx, WED)).recipients[0]).toMatchObject({ last_sent_at: null, last_open: null });
    expect((await runReportMail(ctx, at('2026-12-28'))).sent).toBe(1);
    expect(mail.sent[1]!.text).toContain('This is the first report to this address.');
  });

  it('is refused while the node sends no mail, and says when the mail server refused it', async () => {
    await setReportMailRecipient(ctx, BY, { email: TO }, WED);
    mail.enabled = false;
    expect(await testReportMail(ctx, BY, TO, WED)).toMatchObject({ ok: false, status: 409, code: 'MAIL_OFF' });
    mail.enabled = true; mail.outcome = 'failed';
    expect(await testReportMail(ctx, BY, TO, WED)).toMatchObject({ ok: false, status: 502, code: 'MAIL_FAILED' });
    // Nothing reached the address, so the next try is not told that a test went a moment ago.
    mail.outcome = 'sent';
    expect(await testReportMail(ctx, BY, TO, new Date(WED.getTime() + 5_000))).toEqual({ ok: true, data: { email: TO, sent: true } });
  });
});

describe('what is sent', () => {
  it('the mail names no account and no app; the workbook goes only where it was asked for, and names them', async () => {
    await setReportMailRecipient(ctx, BY, { email: TO, every: 'week' }, WED);
    await setReportMailRecipient(ctx, BY, { email: 'full@example.test', every: 'week', full: true }, WED);
    await runReportMail(ctx, at('2026-12-28'));
    const [short, full] = mail.sent as [Sent, Sent];
    // Read without the stop token: it is random letters, and on 2026-12-25 one of them held "bob".
    for (const m of [short, full]) {
      const words = (m.html + m.text + m.subject).replaceAll(tokenIn(m), '');
      for (const name of ['alice', 'bob', 'shop', 'notes']) expect(words).not.toContain(name);
    }
    expect(short.attachments).toEqual([]);
    expect(full.attachments[0]!.filename).toBe('compliance-2026-12-28.xlsx');
    const read = JSON.stringify(await extractFileText(full.attachments[0]!.content, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'r.xlsx'));
    // One text of each of the five sheets: the summary, the open items, the AI uses, the AI Act and the limits.
    for (const text of ['Apps with something open', 'alice/shop', 'bob/notes', "the app's maker", 'Shop helper', 'Obligation', 'What this report does not cover']) expect(read).toContain(text);
  });

  it('puts what the law sets a deadline for first, whatever its number', () => {
    const text = composeReportMail(report() as never, { lang: 'en', every: 'week', full: false, previous: null, nodeId: NODE, pageUrl: 'https://p', stopUrl: 'https://s' }).text;
    expect(text.indexOf(kindWords('request-overdue', 'en'))).toBeLessThan(text.indexOf(kindWords('app-uses-ai-not-in-register', 'en')));
    expect(text).toContain('the law sets a deadline');
  });

  it('leaves no key and no unfilled place in any language', () => {
    for (const lang of ['en', 'fi', 'es'] as const) {
      for (const every of ['week', 'month'] as const) {
        for (const previous of [null, 12, 1, 50]) {
          const m = composeReportMail(report() as never, { lang, every, full: true, previous, nodeId: NODE, pageUrl: 'https://p', stopUrl: 'https://s' });
          expect(m.subject + m.text).not.toMatch(/complianceMail|\{\{|\{\w+\}|admin\.compliance|app-uses-ai|request-overdue/);
        }
      }
      for (const n of ['none', 'one', 'many']) expect(createT(lang)(`complianceMail.open.${n}`)).not.toContain('complianceMail');
    }
  });
});

describe('the reader stops the mails', () => {
  it('the token takes its own address off, tells the operators, and works once', async () => {
    await setReportMailRecipient(ctx, BY, { email: TO, every: 'week' }, WED);
    await setReportMailRecipient(ctx, BY, { email: 'other@example.test', every: 'week' }, WED);
    await runReportMail(ctx, at('2026-12-28'));
    const mine = mail.sent.find(m => m.to === TO)!;
    const token = tokenIn(mine);
    expect(mine.headers['List-Unsubscribe']).toBe(`<https://node.test/v1/public/compliance-report-mail/stop?token=${token}>`);
    expect(mine.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    for (const bad of [undefined, '', 'x', token.slice(1), [token], { token }]) expect(await recipientOfStopToken(ctx, bad)).toBeNull();
    const hit = await recipientOfStopToken(ctx, token);
    expect(await stopReportMail(ctx, hit!.id)).toEqual({ stopped: true });
    expect((await reportMailView(ctx)).recipients.map(r => r.email)).toEqual(['other@example.test']);
    expect(bells).toEqual([{ to: `olga@${NODE}`, type: 'compliance_report_mail_stopped' }]);
    expect(await recipientOfStopToken(ctx, token)).toBeNull();
  });
});
