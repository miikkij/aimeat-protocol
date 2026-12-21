/**
 * @file test/unit/company-smtp-entra.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's own sending identity with authMethod 'entra': the send fetches an app-only
 *   token for Exchange Online with the company's client secret and signs in to the mail server with
 *   XOAUTH2, never with a password. A local token endpoint and a local SMTP listener stand in for
 *   Entra ID and Exchange Online, so the whole send runs on loopback.
 * @version-history
 *   2026-12-21 — A newly saved client secret gets a new token (the kept token is found by the ciphertext).
 *   2026-12-20 — Initial (wish-yrityksen-oma-smtp-ilman-salasanaa-exchange-online-basic-aut).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer as createNetServer, type Server as NetServer, type AddressInfo } from 'node:net';
import { sendAsCompany, ENTRA_SMTP_SCOPE, type CompanySender } from '../../src/services/company/company-smtp.js';
import type { CompanySmtpRecord } from '../../src/models/company-smtp-schemas.js';

const TENANT = 'contoso.onmicrosoft.com';
const CLIENT = '11111111-2222-3333-4444-555555555555';
const SECRET = 'app-secret-value';

let tokenServer: HttpServer;
let tokenUrl = '';
let tokenAnswer: { status: number; body: Record<string, unknown> } = { status: 200, body: { access_token: 'token-1', expires_in: 3600 } };
const tokenRequests: URLSearchParams[] = [];

let smtpServer: NetServer;
let smtpPort = 0;
const authLines: string[] = [];

const savedEnv = { egress: process.env.AIMEAT_ALLOW_PRIVATE_EGRESS };

beforeAll(async () => {
  process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';
  tokenServer = createHttpServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      tokenRequests.push(new URLSearchParams(body));
      res.writeHead(tokenAnswer.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(tokenAnswer.body));
    });
  });
  await new Promise<void>((r) => tokenServer.listen(0, '127.0.0.1', () => r()));
  tokenUrl = `http://127.0.0.1:${(tokenServer.address() as AddressInfo).port}`;

  // Just enough SMTP for one message: it offers XOAUTH2 and records the AUTH line it gets.
  smtpServer = createNetServer((sock) => {
    let inData = false;
    let buf = '';
    sock.write('220 test ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let i: number;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (inData) {
          if (line === '.') { inData = false; sock.write('250 queued\r\n'); }
          continue;
        }
        const verb = line.split(' ')[0]!.toUpperCase();
        if (verb === 'EHLO') sock.write('250-test\r\n250 AUTH XOAUTH2 PLAIN LOGIN\r\n');
        else if (verb === 'AUTH') { authLines.push(line); sock.write('235 2.7.0 Authentication successful\r\n'); }
        else if (verb === 'MAIL' || verb === 'RCPT') sock.write('250 ok\r\n');
        else if (verb === 'DATA') { inData = true; sock.write('354 go\r\n'); }
        else if (verb === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
        else sock.write('250 ok\r\n');
      }
    });
  });
  await new Promise<void>((r) => smtpServer.listen(0, '127.0.0.1', () => r()));
  smtpPort = (smtpServer.address() as AddressInfo).port;
});

afterAll(async () => {
  if (savedEnv.egress === undefined) delete process.env.AIMEAT_ALLOW_PRIVATE_EGRESS;
  else process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = savedEnv.egress;
  await new Promise<void>((r) => tokenServer.close(() => r()));
  await new Promise<void>((r) => smtpServer.close(() => r()));
});

function sender(companyId: string, over: Partial<CompanySmtpRecord> = {}): CompanySender {
  const now = new Date().toISOString();
  return {
    smtp: {
      companyId, ownerGhii: 'alice@test-node', host: '127.0.0.1', port: smtpPort, secure: false,
      username: 'laskutus@contoso.example', passwordEnc: 'sealed', authMethod: 'entra',
      entraTenantId: TENANT, entraClientId: CLIENT,
      fromAddress: 'laskutus@contoso.example', fromName: 'Contoso', replyTo: null, createdAt: now, updatedAt: now,
      ...over,
    },
    password: SECRET,
    privateHosts: [],
    entraAuthority: tokenUrl,
  };
}

describe('company SMTP with an Entra app registration', () => {
  it('fetches an Exchange Online token with the client secret and signs in with XOAUTH2', async () => {
    tokenAnswer = { status: 200, body: { access_token: 'token-1', expires_in: 3600 } };
    const before = tokenRequests.length;
    const out = await sendAsCompany(sender('co-entra-1'), 'bob@example.com', 'Lasku 1', '<p>x</p>', 'x');
    expect(out).toEqual({ ok: true });

    const req = tokenRequests[before]!;
    expect(req.get('grant_type')).toBe('client_credentials');
    expect(req.get('client_id')).toBe(CLIENT);
    expect(req.get('client_secret')).toBe(SECRET);
    expect(req.get('scope')).toBe(ENTRA_SMTP_SCOPE);

    const auth = authLines.at(-1)!;
    expect(auth.startsWith('AUTH XOAUTH2 ')).toBe(true);
    const decoded = Buffer.from(auth.slice('AUTH XOAUTH2 '.length), 'base64').toString('utf8');
    expect(decoded).toBe('user=laskutus@contoso.example\x01auth=Bearer token-1\x01\x01');
    expect(decoded).not.toContain(SECRET);
  });

  it('keeps the token for the next send instead of asking Entra ID again', async () => {
    const before = tokenRequests.length;
    expect(await sendAsCompany(sender('co-entra-1'), 'bob@example.com', 'Lasku 2', '<p>x</p>', 'x')).toEqual({ ok: true });
    expect(tokenRequests.length).toBe(before);
  });

  it('a newly saved client secret gets a new token, and the old token is not used again', async () => {
    tokenAnswer = { status: 200, body: { access_token: 'token-new', expires_in: 3600 } };
    const before = tokenRequests.length;
    const renewed = { ...sender('co-entra-1', { passwordEnc: 'sealed-again' }), password: 'app-secret-renewed' };
    expect(await sendAsCompany(renewed, 'bob@example.com', 'Lasku 2b', '<p>x</p>', 'x')).toEqual({ ok: true });
    expect(tokenRequests.length).toBe(before + 1);
    expect(tokenRequests.at(-1)!.get('client_secret')).toBe('app-secret-renewed');
    const decoded = Buffer.from(authLines.at(-1)!.slice('AUTH XOAUTH2 '.length), 'base64').toString('utf8');
    expect(decoded).toBe('user=laskutus@contoso.example\x01auth=Bearer token-new\x01\x01');
  });

  it('signs in as the from address when no mailbox is named', async () => {
    tokenAnswer = { status: 200, body: { access_token: 'token-2', expires_in: 3600 } };
    const out = await sendAsCompany(sender('co-entra-2', { username: null, fromAddress: 'myynti@contoso.example' }), 'bob@example.com', 'Lasku 3', '<p>x</p>', 'x');
    expect(out).toEqual({ ok: true });
    const decoded = Buffer.from(authLines.at(-1)!.slice('AUTH XOAUTH2 '.length), 'base64').toString('utf8');
    expect(decoded).toBe('user=myynti@contoso.example\x01auth=Bearer token-2\x01\x01');
  });

  it('an expired client secret fails the send in fixed words that name the company\'s field, and nothing reaches the mail server', async () => {
    tokenAnswer = { status: 401, body: { error: 'invalid_client', error_description: 'AADSTS7000222: The provided client secret keys are expired.', error_codes: [7000222] } };
    const authsBefore = authLines.length;
    const out = await sendAsCompany(sender('co-entra-3'), 'bob@example.com', 'Lasku 4', '<p>x</p>', 'x');
    expect(out.ok).toBe(false);
    const error = (out as { error: string }).error;
    expect(error).toContain('ENTRA_SECRET_EXPIRED');
    expect(error).toContain("company's sending identity");
    // The node's own Entra settings are not what a company's owner set, so none is named.
    expect(error).not.toMatch(/AIMEAT_[A-Z_]+/);
    expect(authLines.length).toBe(authsBefore);
  });

  it('an identity without a stored client secret is refused before any request', async () => {
    const before = tokenRequests.length;
    const s = sender('co-entra-4');
    const out = await sendAsCompany({ ...s, password: null }, 'bob@example.com', 'Lasku 5', '<p>x</p>', 'x');
    expect(out.ok).toBe(false);
    expect(tokenRequests.length).toBe(before);
  });

  it('a password identity still signs in with the username and the password', async () => {
    const s = sender('co-pass-1', { authMethod: 'password', entraTenantId: null, entraClientId: null, username: 'smtp-user' });
    const out = await sendAsCompany({ ...s, password: 'mailbox-password' }, 'bob@example.com', 'Lasku 6', '<p>x</p>', 'x');
    expect(out).toEqual({ ok: true });
    expect(authLines.at(-1)!.startsWith('AUTH PLAIN') || authLines.at(-1)!.startsWith('AUTH LOGIN')).toBe(true);
  });
});
