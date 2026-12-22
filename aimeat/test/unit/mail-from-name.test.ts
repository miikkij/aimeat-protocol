/**
 * @file test/unit/mail-from-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The From of a mail sent under a caller's own display name, and the lines of the digest's
 *   text form (security review portion 37). The mail library is the real one with its JSON transport, so
 *   the From read here is the one it would write.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mail-from-name.test.ts
 * @version-history
 *   2026-12-22 — Initial. Red on the old source: a configured From with a name gave "Shop>", and a name
 *     that ends in a backslash changed the address, on the node's mail and on a company's.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';

const sent: Array<{ from: { name: string; address: string } }> = [];
vi.mock('nodemailer', async (orig) => {
  const real = await orig<typeof import('nodemailer')>();
  return {
    ...real,
    createTransport: () => {
      const json = real.createTransport({ jsonTransport: true });
      return { sendMail: async (m: object) => { const r = await json.sendMail(m); sent.push(JSON.parse(String(r.message))); return r; }, close: () => {} };
    },
  };
});

const { createEmailService } = await import('../../src/services/email.js');
const { sendAsCompany } = await import('../../src/services/company/company-smtp.js');
const { notificationDigestEmail } = await import('../../src/services/email/templates-digest.js');

const service = (smtpFrom: string) => createEmailService({
  nodeId: 'node', emailEnabled: true, emailTransport: 'smtp', smtpHost: 'smtp.example.test', smtpPort: 587, smtpFrom,
} as unknown as AimeatConfig);

describe('the From of a mail under the caller\'s display name', () => {
  beforeEach(() => { sent.length = 0; });

  it.each([
    ['Shop', 'AIMEAT <noreply@example.test>'],
    ['Shop', 'noreply@example.test'],
    ['Shop\\', 'noreply@example.test'],
    ['Shop\\', 'AIMEAT <noreply@example.test>'],
  ])('name %j with the configured From %j: the name as given, the node\'s address', async (fromName, smtpFrom) => {
    expect(await service(smtpFrom).sendWithAttachments('bob@example.test', 's', '<p>x</p>', 'x', [], { fromName })).toBe(true);
    expect(sent[0]?.from).toEqual({ name: fromName, address: 'noreply@example.test' });
  });

  it('without a name of its own the mail carries the configured From (use kept)', async () => {
    await service('AIMEAT <noreply@example.test>').sendWithAttachments('bob@example.test', 's', '<p>x</p>', 'x', []);
    expect(sent[0]?.from).toEqual({ name: 'AIMEAT', address: 'noreply@example.test' });
  });
});

describe('the From of a mail through a company\'s own server', () => {
  beforeEach(() => { sent.length = 0; });
  const at = '2026-12-22T00:00:00.000Z';
  const send = (fromName: string | null) => sendAsCompany({
    smtp: {
      companyId: 'co-from', ownerGhii: 'alice@node', host: '127.0.0.1', port: 25, secure: false, username: null, passwordEnc: null, authMethod: 'password',
      entraTenantId: null, entraClientId: null, fromAddress: 'sales@example.test', fromName, replyTo: null, createdAt: at, updatedAt: at,
    },
    password: null, privateHosts: ['127.0.0.1'],
  }, 'bob@example.test', 's', '<p>x</p>', 'x');

  it.each(['Shop', 'Shop\\', 'Shop "North"', 'Shop, North'])('name %j: the name as given, the company\'s address', async (fromName) => {
    expect(await send(fromName)).toEqual({ ok: true });
    expect(sent[0]?.from).toEqual({ name: fromName, address: 'sales@example.test' });
  });

  it('without a name the mail carries the address alone (use kept)', async () => {
    expect(await send(null)).toEqual({ ok: true });
    expect(sent[0]?.from).toEqual({ name: '', address: 'sales@example.test' });
  });
});

describe('the digest\'s text form', () => {
  it('prints one line for a title with a line break in it', () => {
    const { text } = notificationDigestEmail({ count: 1, items: [{ title: 'First\n- Second', body: '' }], pageUrl: 'https://node.example/n' } as never, 'en');
    expect(text).toContain('\n- First - Second\n');
  });
});
