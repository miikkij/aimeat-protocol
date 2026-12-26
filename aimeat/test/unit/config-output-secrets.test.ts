/**
 * @file test/unit/config-output-secrets.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the start log, `aimeat config` and `aimeat validate` print of the database address
 *   and of the admin password. The three print the address through one helper (utils/db-url-mask.ts):
 *   no part of a password is shown, wherever the address carries it, and the host, port and database
 *   name stay readable for the operator who looks for a connection fault.
 * @usage cd aimeat && pnpm exec vitest run test/unit/config-output-secrets.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77, F-71bbe41e9b, F-72b1a689a0, F-b8b0ff8c9d).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { formatConfig } from '../../src/utils/env-config.js';
import { validateEnv } from '../../src/utils/env-validator.js';
import { logger } from '../../src/utils/logger.js';

vi.mock('../../src/storage/storage-factory.js', async (o) => ({
  ...(await o<object>()), createStorage: async () => new SqliteStorage(':memory:'),
}));
const { initializeConfig } = await import('../../src/server-bootstrap/config-init.js');

/** The value line `aimeat config` prints for one variable. */
function printed(config: AimeatConfig, envVar: string): string {
  const lines = formatConfig(config).split('\n');
  return lines[lines.findIndex(l => l.trim().split(' ')[0] === envVar) + 2].trim();
}
const postgres = (dbUrl: string): AimeatConfig => ({ ...loadConfig().config, storageProvider: 'postgres-kysely', dbUrl }) as AimeatConfig;

/** The line the start writes about its storage. */
async function startLine(dbUrl: string): Promise<string> {
  const info = vi.spyOn(logger, 'info');
  const { storage } = await initializeConfig(postgres(dbUrl));
  (storage as unknown as { close(): void }).close();
  return String(info.mock.calls.map(c => c[0]).find(l => String(l).includes('storage')));
}

/** Every address here has a password made of the pieces `Zq1`, `Zq2`; [address, what stays readable]. */
const ADDRESSES: Array<[string, string[]]> = [
  ['postgresql://app:Zq1@db.example.com:5432/aimeat', ['db.example.com:5432/aimeat']],
  ['postgresql://app:Zq1@Zq2@db.example.com:5432/aimeat', ['db.example.com:5432/aimeat']],
  ['postgresql://app:Zq1/Zq2@db.example.com/aimeat', ['db.example.com/aimeat']],
  ['postgresql://db.example.com:5432/aimeat?user=app&password=Zq1&sslmode=require', ['db.example.com:5432/aimeat', 'sslmode=require']],
  ['postgresql://db.example.com/aimeat?user=app&password=Zq1@Zq2', []],
  ['postgresql://db.example.com/aimeat?sslpassword=Zq1&pass%77ord=Zq2', ['db.example.com/aimeat']],
  ['postgresql://app:Zq1?Zq2@db.example.com/aimeat', []],
  ['postgresql://app:Zq1#Zq2@db.example.com/aimeat', []],
  ['postgresql://app:Zq1', []],
  ['host=db.example.com user=app password=Zq1', []],
];

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('the database address in what the node prints', () => {
  it.each(ADDRESSES)('holds no part of the password: %s', async (dbUrl, readable) => {
    for (const line of [printed(postgres(dbUrl), 'DATABASE_URL'), await startLine(dbUrl)]) {
      expect(line).not.toMatch(/Zq/);
      for (const part of readable) expect(line).toContain(part);
    }
  });

  it('holds none in the validation report of an address that does not parse', () => {
    vi.stubEnv('AIMEAT_STORAGE', 'postgres-kysely');
    for (const url of ['postgresql://app:Zq1/Zq2@db.example.com:x/aimeat', 'postgresql://db.example.com:x/aimeat?password=Zq1', 'postgresql://app:Zq1']) {
      vi.stubEnv('DATABASE_URL', url);
      const found = validateEnv().find(r => r.variable === 'DATABASE_URL');
      expect(found?.level).toBe('error');
      expect(found?.message).not.toMatch(/Zq/);
    }
  });
});

describe('the admin password in aimeat config', () => {
  it.each(['Abcdefg9', 'Abcdefghijklmnopqrs9'])('is not shown in part, nor its length: %s', (adminPassword) => {
    expect(printed({ ...loadConfig().config, adminPassword } as AimeatConfig, 'AIMEAT_ADMIN_PASSWORD')).toBe('Value: ****');
  });

  it('a long key keeps its first and last characters, so an operator recognises it, and a short one is hidden', () => {
    const config = { ...loadConfig().config, consulToken: 'ab12345678901234567890yz', vapidPrivateKey: 'abcdefg' } as unknown as AimeatConfig;
    expect(printed(config, 'AIMEAT_CONSUL_TOKEN')).toMatch(/^Value: ab\*+yz$/);
    expect(printed(config, 'AIMEAT_VAPID_PRIVATE_KEY')).toBe('Value: ****');
  });
});
