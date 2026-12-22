/**
 * @file test/unit/mail-log-no-address.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node keeps and logs of a mail the server refused (security review portion 37,
 *   F-6b897f4a05): no recipient address and no subject, in any log line or in the failure the Email page
 *   shows; the code, the SMTP status, the enhanced status, the mail's type and the rest of the server's
 *   sentence stay, so an operator can still find the fault.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mail-log-no-address.test.ts
 * @version-history
 *   2026-12-22 — Initial. Red on the old source: the address and the subject were in the log lines.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const lines: string[] = [];
vi.mock('../../src/utils/logger.js', () => {
  const keep = (message: string, meta?: unknown) => { lines.push(`${message} ${JSON.stringify(meta ?? {})}`); };
  return { logger: { info: keep, warn: keep, error: keep, debug: keep } };
});

/** What the company's mail server does with the next mail. */
let companyServer: () => Promise<unknown> = async () => ({});
vi.mock('nodemailer', async (orig) => ({
  ...await orig<typeof import('nodemailer')>(),
  createTransport: () => ({ sendMail: () => companyServer(), close: () => {} }),
}));

const { sendAsCompany } = await import('../../src/services/company/company-smtp.js');
const { createMailSender } = await import('../../src/services/email/outbox.js');
const { mailTransportHealth, resetMailTransportHealth } = await import('../../src/services/email/transport-health.js');

const mail = { from: 'node@example.test', to: 'bob@example.test', subject: 'Bob, about your appointment', html: '<p>x</p>', text: 'x', type: 'notification' };
const refusal = (message: string) => Object.assign(new Error(message), { code: 'EENVELOPE', responseCode: 550 });

const deliver = async (send: () => Promise<unknown>) => {
  const sender = createMailSender({ sendMail: send } as never, { config: { nodeId: 'node' } as never });
  const done = sender(mail);
  await vi.advanceTimersByTimeAsync(1_000 + 3_000 + 9_000);
  return done;
};

describe('the log and the kept failure of a refused mail', () => {
  beforeEach(() => { vi.useFakeTimers(); lines.length = 0; resetMailTransportHealth(); });
  afterEach(() => { vi.useRealTimers(); });

  it('carry no address and no subject, and keep what names the fault', async () => {
    expect(await deliver(async () => { throw refusal("Can't send mail - all recipients were rejected: 550 5.1.1 <bob@example.test> user unknown"); })).toBe(false);
    const log = lines.join('\n');
    expect(log).not.toContain('bob@example.test');
    expect(log).not.toContain('appointment');
    expect(log).toContain('notification');
    expect(log).toContain('EENVELOPE');
    expect(log).toContain('550 5.1.1 <[address]> user unknown');
    expect(mailTransportHealth().lastFailure).toMatchObject({
      code: 'EENVELOPE', status: 550, message: "Can't send mail - all recipients were rejected: 550 5.1.1 <[address]> user unknown",
    });
  });

  it('an address without a top-level domain is replaced too', async () => {
    await deliver(async () => { throw refusal('550 <bob@mailhost>: Recipient address rejected'); });
    expect(mailTransportHealth().lastFailure?.message).toBe('550 <[address]>: Recipient address rejected');
  });

  it('a message with no address is kept word for word (use kept)', async () => {
    const said = 'Invalid login: 535 5.7.8 Authentication failed, see AIMEAT_SMTP_USER @ the mail host';
    await deliver(async () => { throw refusal(said); });
    expect(mailTransportHealth().lastFailure?.message).toBe(said);
  });

  it('a sent mail is logged by its type', async () => {
    expect(await deliver(async () => ({}))).toBe(true);
    expect(lines.join('\n')).toContain('Email sent successfully: notification');
    expect(lines.join('\n')).not.toContain('appointment');
  });
});

describe('the log of a mail through a company\'s own server', () => {
  beforeEach(() => { lines.length = 0; });
  const at = '2026-12-22T00:00:00.000Z';
  const send = (over: object = {}) => sendAsCompany({
    smtp: {
      companyId: 'co-log', ownerGhii: 'alice@node', host: '127.0.0.1', port: 25, secure: false, username: null, passwordEnc: null, authMethod: 'password',
      entraTenantId: null, entraClientId: null, fromAddress: 'sales@example.test', fromName: 'Shop', replyTo: null, createdAt: at, updatedAt: at, ...over,
    },
    password: 'secret', privateHosts: ['127.0.0.1'], entraAuthority: 'not a url',
  }, mail.to, mail.subject, mail.html, mail.text);

  it('a refused one: no address and no subject, and what names the fault stays', async () => {
    companyServer = async () => { throw refusal("Can't send mail - all recipients were rejected: 550 5.1.1 <bob@example.test> user unknown"); };
    expect(await send()).toMatchObject({ ok: false, error: expect.stringContaining('EENVELOPE, SMTP 550') });
    const log = lines.join('\n');
    expect(log).not.toContain('bob@example.test');
    expect(log).not.toContain('appointment');
    expect(log).toContain('Company SMTP send failed: outbound');
    expect(log).toContain('EENVELOPE');
    expect(log).toContain('550 5.1.1 <[address]> user unknown');
  });

  it('a sent one and one whose sign-in token was refused: no subject', async () => {
    companyServer = async () => ({});
    expect(await send()).toEqual({ ok: true });
    expect((await send({ authMethod: 'entra', entraTenantId: 'tenant', entraClientId: 'client' })).ok).toBe(false);
    const log = lines.join('\n');
    expect(log).toContain('Company SMTP send ok: outbound');
    expect(log).toContain('Company SMTP token refused: outbound');
    expect(log).not.toContain('appointment');
  });
});
