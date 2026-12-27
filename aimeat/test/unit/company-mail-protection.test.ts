/**
 * @file test/unit/company-mail-protection.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's mailbox password and the connection it goes over (services/company/company-smtp.ts;
 *   security review portion 79, F-2a53943bdb), with a mail server that offers no STARTTLS:
 *   - DENIAL: the password does not reach it, and the failure says where the owner allows it;
 *   - USE KEPT: the owner's choice sends the mail, on REST and through aimeat_company_update; the choice
 *     stays with its server and goes when the server changes; a server with no sign-in is not held.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-mail-protection.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-27 — The choice beside a save made at the same moment (change prover).
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import http from 'node:http';
import { createServer, type AddressInfo, type Server } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The server under test answers on this machine; for these tests it is a server somewhere on the internet.
vi.mock('../../src/services/company/internal/smtp-host-check.js', () => ({
  checkSmtpHost: async () => ({ ok: true, address: '127.0.0.1' }), isListedPrivateHost: () => false,
}));
vi.mock('../../src/utils/blocked-ip.js', async (original) => ({ ...(await original<typeof import('../../src/utils/blocked-ip.js')>()), isLoopbackIp: () => false }));

import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerCompanyTools } from '../../src/mcp/companies.js';
import type { CompanyRecord } from '../../src/models/company-schemas.js';
import { companiesRouter } from '../../src/routes/companies.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { getCompanySmtpPublic, resolveCompanySender, sendAsCompany, setCompanySmtp, setCompanySmtpProtection } from '../../src/services/company/company-smtp.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE = 'mail-protection-001';
const ALICE = `alice@${NODE}`;
let storage: SqliteStorage;
let config: AimeatConfig;
let company: CompanyRecord;
let smtp: Server;
let port = 0;
let said: string[] = [];
const s = (): Storage => storage as unknown as Storage;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig({ checkSettings: false }).config, nodeId: NODE, baseUrl: 'https://node.example', encryptionKey: 'b'.repeat(64) } as AimeatConfig;
  await storage.createOwner({ name: 'alice', displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: '2026-12-01T00:00:00.000Z' });
  company = await createCompany(s(), ALICE, { name: 'Alice Oy', slug: 'alice-oy' } as never);
  said = [];
  // Takes a mail and records every line. It offers a sign-in and no STARTTLS.
  smtp = createServer(sock => {
    let data = false, buf = '';
    sock.on('error', () => undefined);
    sock.write('220 test\r\n');
    sock.on('data', chunk => {
      buf += chunk.toString('utf8');
      for (let i = buf.indexOf('\r\n'); i >= 0; i = buf.indexOf('\r\n')) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (data) { if (line === '.') { data = false; sock.write('250 queued\r\n'); } continue; }
        said.push(line);
        const verb = line.split(' ')[0]!.toUpperCase();
        if (verb === 'EHLO') sock.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (verb === 'AUTH') sock.write('235 ok\r\n');
        else if (verb === 'DATA') { data = true; sock.write('354 go\r\n'); }
        else if (verb === 'STARTTLS') sock.write('502 not here\r\n');
        else if (verb === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); } else sock.write('250 ok\r\n');
      }
    });
  });
  await new Promise<void>(r => smtp.listen(0, '127.0.0.1', r));
  port = (smtp.address() as AddressInfo).port;
});
afterEach(async () => { vi.restoreAllMocks(); await new Promise<void>(r => smtp.close(() => r())); storage.close(); });

const save = (over: Partial<Parameters<typeof setCompanySmtp>[4]> = {}) =>
  setCompanySmtp(config, s(), ALICE, company.id, { host: 'smtp.example.test', port, username: 'alice', password: 'box-password', fromAddress: 'sales@example.test', ...over });
const send = async () => sendAsCompany((await resolveCompanySender(config, s(), company))!, 'bob@example.test', 'Hello', '<p>x</p>', 'x');
const signedIn = (): boolean => said.some(l => l.toUpperCase().startsWith('AUTH'));
const allowed = async () => (await getCompanySmtpPublic(s(), ALICE, company.id))!.allowUnprotected;

describe('a mail server that offers no protected connection', () => {
  it('DENIAL: does not get the password, and the failure says where the owner allows it', async () => {
    await save();
    const out = await send();
    expect(out).toMatchObject({ ok: false });
    expect(signedIn()).toBe(false);
    const words = (out as { error: string }).error;
    expect(words).toContain('https://node.example/v1/profile?tab=companies');
    expect(words).toContain('mail_without_protection');
  });

  it('USE KEPT: gets the mail when the owner allows it, and stops getting it when they take it back', async () => {
    await save();
    expect((await setCompanySmtpProtection(s(), ALICE, company.id, true)).allowUnprotected).toBe(true);
    expect(await send()).toEqual({ ok: true });
    expect(signedIn()).toBe(true);
    said = [];
    await setCompanySmtpProtection(s(), ALICE, company.id, false);
    expect(await send()).toMatchObject({ ok: false });
    expect(signedIn()).toBe(false);
  });

  it('USE KEPT: one that asks for no sign-in gets the mail as before', async () => {
    await save({ username: null, password: null });
    expect(await send()).toEqual({ ok: true });
  });
});

describe('the choice about one server beside a change made at the same moment', () => {
  /** Runs `other` once, right after the next read of the stored mail settings. */
  const afterTheRead = (other: () => Promise<unknown>) => {
    const real = storage.getCompanySmtp.bind(storage);
    vi.spyOn(storage, 'getCompanySmtp').mockImplementationOnce(async (id: string) => { const row = await real(id); await other(); return row; });
  };
  const now = async () => (await storage.getCompanySmtp(company.id))!;

  it('a yes about the old server does not land on the server saved meanwhile, and the owner is told', async () => {
    await save();
    afterTheRead(() => save({ host: 'smtp.new.test' }));
    const answer = await setCompanySmtpProtection(s(), ALICE, company.id, true).catch((e: unknown) => e);
    expect(await now()).toMatchObject({ host: 'smtp.new.test', allowUnprotected: false });
    expect(answer).toMatchObject({ code: 'MAIL_SERVER_CHANGED', statusCode: 409 });
  });

  it('a yes taken back stays taken back beside a save that does not name it, and the answer says so', async () => {
    await save({ allowUnprotected: true });
    afterTheRead(() => setCompanySmtpProtection(s(), ALICE, company.id, false));
    const saved = await save({ fromName: 'Alice Oy' });
    expect(await now()).toMatchObject({ fromName: 'Alice Oy', allowUnprotected: false });
    expect(saved.smtp.allowUnprotected).toBe(false);
  });

  it('a save that leaves the choice out keeps no yes given meanwhile to another server', async () => {
    await save();
    afterTheRead(() => save({ host: 'smtp.new.test', allowUnprotected: true }));
    await save({ fromName: 'Alice Oy' });
    expect(await now()).toMatchObject({ host: 'smtp.example.test', allowUnprotected: false });
  });

  it('USE KEPT: the same server written with other letters keeps the choice', async () => {
    await save({ allowUnprotected: true });
    expect((await save({ host: 'SMTP.example.test' })).smtp.allowUnprotected).toBe(true);
    expect((await now()).allowUnprotected).toBe(true);
  });
});

describe('the owner\'s choice', () => {
  it('is no until it is made, stays at a save that leaves it out, and goes with the server it was made for', async () => {
    await save();
    expect(await allowed()).toBe(false);
    await save({ allowUnprotected: true });
    expect(await allowed()).toBe(true);
    await save({ fromName: 'Alice Oy' });
    expect(await allowed()).toBe(true);
    await save({ host: 'smtp.other.test' });
    expect(await allowed()).toBe(false);
  });

  it('is changed with the company permission over REST and the MCP tool, which keep the password and never show it', async () => {
    await save();
    let scopes = ['company:write'];
    const web = express();
    web.use(express.json());
    web.use((req, _res, next) => { req.auth = { sub: `claude#${ALICE}`, owner: 'alice', roles: ['agent'], scopes } as never; next(); });
    web.use(companiesRouter(config, s()));
    const server = http.createServer(web);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const patch = async (body: unknown) => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/companies/${company.id}/smtp`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, text: await res.text() };
    };
    try {
      const ok = await patch({ allow_unprotected: true });
      expect(ok.status).toBe(200);
      expect(ok.text).not.toMatch(/box-password|passwordEnc/);
      expect(await allowed()).toBe(true);
      scopes = ['company:read', 'memory:write'];
      expect((await patch({ allow_unprotected: false })).status).toBe(403);
      expect(await allowed()).toBe(true);
    } finally { await new Promise<void>(r => server.close(() => r())); }

    type Handler = (i: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>;
    const tools = new Map<string, Handler>();
    const gaii = `claude#${ALICE}`;
    registerCompanyTools({ registerTool: (n: string, _d: unknown, h: Handler) => { tools.set(n, h); } } as never, s(), config, () => gaii, ['company:write'],
      () => agentSessionCaller(gaii, 'alice', ['company:write'], NODE, s()));
    const out = await tools.get('aimeat_company_update')!({ company_id: company.id, mail_without_protection: false });
    expect(out.isError, out.content[0]!.text).toBeFalsy();
    expect(out.content[0]!.text).not.toMatch(/box-password|passwordEnc/);
    expect(await allowed()).toBe(false);
    await setCompanySmtpProtection(s(), ALICE, company.id, true);
    expect(await send()).toEqual({ ok: true });
  });

  it('is refused where there is nothing to choose', async () => {
    await expect(setCompanySmtpProtection(s(), ALICE, company.id, true)).rejects.toMatchObject({ code: 'NO_COMPANY_MAIL', statusCode: 409 });
    await expect(setCompanySmtpProtection(s(), `bob@${NODE}`, company.id, true)).rejects.toMatchObject({ statusCode: expect.any(Number) });
  });
});
