/**
 * @file test/unit/mail-server-live.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the node sends mail, and through which server, on real SMTP servers:
 *   - the switch and the server decide it together, whichever source gave them, and an unset switch
 *     follows the server;
 *   - a server saved on the running node carries the next mail, with no restart;
 *   - when the server, the port or the encryption changes while a mail password is set, the operators
 *     get one Security page entry, and the change itself goes through.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mail-server-live.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, C3 and F-ffd883bcca).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type AddressInfo } from 'node:net';
import { applyConfigOverrides, loadConfig, type AimeatConfig } from '../../src/config.js';
import { mailIsOn } from '../../src/config/smtp.js';
import { applyConfigChanges } from '../../src/services/config/apply.js';
import { ConfigProvenance } from '../../src/services/config/provenance.js';
import { createEmailService } from '../../src/services/email.js';
import { MAIL_SERVER_INCIDENT_TYPE, noteMailServer } from '../../src/services/email/server-notice.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { logger } from '../../src/utils/logger.js';
import { startFakeSmtp, type FakeSmtp } from '../helpers/fake-smtp.js';

const freePort = () => new Promise<number>((resolve, reject) => {
  const probe = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = probe.address() as AddressInfo;
    probe.close(() => resolve(port));
  });
});

const before = { ...process.env };
let first: FakeSmtp, second: FakeSmtp;
let firstPort: number, secondPort: number;
let dir: string, file: SqliteStorage, storage: Storage;

beforeAll(async () => {
  firstPort = await freePort();
  first = await startFakeSmtp({ port: firstPort });
  secondPort = await freePort();
  second = await startFakeSmtp({ port: secondPort });
});
afterAll(async () => { await first.close(); await second.close(); });
beforeEach(() => {
  for (const k of Object.keys(process.env)) if (/^AIMEAT_(SMTP|EMAIL)_/.test(k)) delete process.env[k];
  dir = mkdtempSync(join(tmpdir(), 'aimeat-mail-'));
  file = new SqliteStorage(join(dir, 'node.db'));
  storage = file as unknown as Storage;
});
afterEach(async () => {
  first.clear(); second.clear();
  await file.close();
  rmSync(dir, { recursive: true, force: true });
  for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
  Object.assign(process.env, before);
});

const start = (env: Record<string, string>): AimeatConfig => { Object.assign(process.env, env); return loadConfig().config; };
/** What an operator, or their agent, saves on the Config page. */
const save = async (config: AimeatConfig, values: Record<string, unknown>) => {
  const { errors } = await applyConfigChanges({ config, storage }, Object.entries(values).map(([path, value]) => ({ path, value })));
  expect(errors).toEqual([]);
};
const entries = async (config: AimeatConfig) =>
  (await listSecurityIncidents(storage, config)).items.filter(i => i.type === MAIL_SERVER_INCIDENT_TYPE);

describe('whether the node sends mail', () => {
  it.each([
    ['nothing set', {}, false],
    ['a server alone', { AIMEAT_SMTP_HOST: 'mail.example' }, true],
    ['a server and the switch on', { AIMEAT_SMTP_HOST: 'mail.example', AIMEAT_EMAIL_ENABLED: 'true' }, true],
    ['a server and the switch off', { AIMEAT_SMTP_HOST: 'mail.example', AIMEAT_EMAIL_ENABLED: 'false' }, false],
    ['the switch on without a server', { AIMEAT_EMAIL_ENABLED: 'true' }, false],
  ])('%s', (_name, env, on) => {
    const config = start(env as Record<string, string>);
    expect([mailIsOn(config), createEmailService(config).enabled]).toEqual([on, on]);
  });

  it('says at the start that the switch is off although a server is set, and only then', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger);
    const said = () => warn.mock.calls.filter(c => String(c[0]).includes('AIMEAT_EMAIL_ENABLED')).length;
    createEmailService(start({}));
    expect(said()).toBe(0);
    createEmailService(start({ AIMEAT_SMTP_HOST: 'mail.example', AIMEAT_EMAIL_ENABLED: 'false' }));
    expect(said()).toBe(1);
    warn.mockRestore();
  });

  it('is the same from the stored settings at start as from the environment', async () => {
    await storage.setConfigValue('email.smtp_host', 'mail.example');
    const config = start({});
    await applyConfigOverrides(config, storage, new ConfigProvenance());
    expect(mailIsOn(config)).toBe(true);

    await storage.setConfigValue('email.enabled', 'false');
    await applyConfigOverrides(config, storage, new ConfigProvenance());
    expect(mailIsOn(config)).toBe(false);
  });
});

describe('a mail server saved while the node runs', () => {
  it('turns mail on and carries the next mail', async () => {
    const config = start({});
    const mail = createEmailService(config, storage);
    expect(await mail.sendNotification('alice@aimeat.test', 'Before', 'x')).toBe(false);

    await save(config, { 'email.smtp_host': '127.0.0.1', 'email.smtp_port': firstPort });
    expect(mail.enabled).toBe(true);
    expect(await mail.sendNotification('alice@aimeat.test', 'After', 'the words')).toBe(true);
    expect((await first.waitForMail('alice@aimeat.test', /./)).subject).toBe('After');
  });

  it('takes over from the one the node started with, and the switch turns mail off at once', async () => {
    const config = start({ AIMEAT_SMTP_HOST: '127.0.0.1', AIMEAT_SMTP_PORT: String(firstPort) });
    const mail = createEmailService(config, storage);
    await mail.sendNotification('alice@aimeat.test', 'One', 'x');
    await save(config, { 'email.smtp_port': secondPort });
    await mail.sendNotification('bob@aimeat.test', 'Two', 'x');
    expect((await first.waitForMail('alice@aimeat.test', /./)).subject).toBe('One');
    expect((await second.waitForMail('bob@aimeat.test', /./)).subject).toBe('Two');

    await save(config, { 'email.enabled': false });
    expect([mail.enabled, await mail.sendNotification('bob@aimeat.test', 'Three', 'x')]).toEqual([false, false]);
  });
});

describe('a changed mail server while a mail password is set', () => {
  const withPassword = () => start({ AIMEAT_SMTP_HOST: 'mail.example', AIMEAT_SMTP_USER: 'node', AIMEAT_SMTP_PASS: 'never-shown-1' });

  it.each([
    ['the server', { 'email.smtp_host': 'other.example' }, 'other.example:587'],
    ['the port', { 'email.smtp_port': 2525 }, 'mail.example:2525'],
    ['the encryption', { 'email.smtp_secure': true }, 'smtp_secure=true'],
    ['the certificate check', { 'email.smtp_reject_unauthorized': false }, 'smtp_reject_unauthorized=false'],
  ])('%s: the change applies and the operators get one entry', async (_name, change, named) => {
    const config = withPassword();
    const mail = createEmailService(config, storage);
    await expect.poll(async () => (await storage.getMemory(`system@${config.nodeId}`, 'email.server-in-use'))?.value).toBeTruthy();
    expect(await entries(config)).toEqual([]);

    await save(config, change);
    expect(mail.enabled).toBe(true);
    await expect.poll(async () => (await entries(config)).length).toBe(1);
    const [entry] = await entries(config);
    expect(entry).toMatchObject({ status: 'open', code: 'MAIL_PASSWORD_GOES_ELSEWHERE' });
    expect(entry.params!.from).toContain('mail.example:587 (smtp_secure=false, smtp_reject_unauthorized=true)');
    expect(entry.params!.to).toContain(named);
    expect(JSON.stringify(entry)).not.toContain('never-shown-1');

    // Told once, by whichever process or start sees it.
    await noteMailServer(storage, config);
    expect(await entries(config)).toHaveLength(1);
  });

  it('without a password nobody is told, and the server is the known one when a password comes', async () => {
    const config = start({ AIMEAT_SMTP_HOST: 'mail.example' });
    await noteMailServer(storage, config);
    await save(config, { 'email.smtp_host': 'other.example' });
    await noteMailServer(storage, config);
    config.smtpPass = 'never-shown-1';
    await noteMailServer(storage, config);
    expect(await entries(config)).toEqual([]);
  });
});
