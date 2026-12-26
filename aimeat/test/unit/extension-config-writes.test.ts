/**
 * @file test/unit/extension-config-writes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writes of an installed extension's config, on a real storage.
 *
 *   ONE WRITER (F-03b0406e0f, F-e76610d3d9, coherence review remark 5). PATCH .../config, the code
 *   hold, the shared vault list, the PATCH of one script and the in-place update each wrote the whole
 *   config from the copy they had read. A write that landed in between was lost: an owner's config
 *   change from an older copy took the operator's code hold away, or brought back a key share the
 *   installer had stopped. Every one of them now writes through writeExtensionConfig
 *   (services/extension/config-write.ts), which lays the change over the config stored now.
 *
 *   THE FIRST-USE KEEP (F-38c974a58f). A plain config value an agent without secrets:manage changed
 *   on an extension older than the first-use rules kept the keep, so the frozen code that builds its
 *   address from that value bound the owner's unbound secret to the host the agent chose. Such a
 *   change takes the keep away now; the account holder's own change keeps it.
 *
 *   FAIL FIRST, 2026-12-17: the three "older copy" cases and "an agent's change takes the keep away"
 *   were red on the old code. The USE KEPT cases were green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-config-writes.test.ts
 * @version-history
 *   2026-12-17 — Initial (security review portion 26).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, ExtensionRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { setExtensionConfig } from '../../src/services/extension/config-set.js';
import { setSharedVaultSecrets, SHARED_VAULT_SECRETS_KEY } from '../../src/services/extension/shared-vault-secrets.js';
import { EXTENSION_CODE_HOLD_KEY } from '../../src/services/extension/code-hold.js';
import { FIRST_USE_KEEP_KEY } from '../../src/services/extension/first-use-keep.js';
import { upsertExtensionInPlace } from '../../src/services/extension/internal/upsert.js';

let s: Storage & { close(): void | Promise<void> };
const config = { nodeId: 'node-1', baseUrl: 'https://node.example', encryptionKey: null } as unknown as AimeatConfig;
const deps = () => ({ storage: s, config });
const AGENT = { isOperator: false, mayChooseSecretHosts: false };
const ALICE = { isOperator: false, mayChooseSecretHosts: true };

function ext(config: Record<string, unknown>): ExtensionRecord {
  return {
    name: 'soc', version: '1.0.0', description: 'config writes', author: 'alice', status: 'inactive', requiredApis: [],
    actions: [{ id: 'run', method: 'POST', path: '/run', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async (ctx) => ctx.config.API_BASE;' }],
    config, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] },
    installedBy: 'alice', installedAt: new Date().toISOString(),
  } as ExtensionRecord;
}
const stored = async () => (await s.getExtension('soc'))!.config;

beforeAll(async () => { s = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof s; });
afterAll(async () => { await s.close(); });
beforeEach(async () => {
  await s.deleteExtension('soc');
  await s.createExtension(ext({ API_BASE: 'https://api.example', MODE: 'daily' }));
});

describe('an extension config written from an older copy', () => {
  it("an owner's config change keeps the operator's code hold written since", async () => {
    const older = (await s.getExtension('soc'))!;
    await s.updateExtension('soc', { config: { ...older.config, [EXTENSION_CODE_HOLD_KEY]: 'req-1' } });
    const out = await setExtensionConfig(deps(), older, { MODE: 'hourly' }, ALICE);
    expect(out.ok).toBe(true);
    const now = await stored();
    expect(now[EXTENSION_CODE_HOLD_KEY]).toBe('req-1');
    expect(now.MODE).toBe('hourly');
  });

  it('a config change does not bring back a key share the installer stopped', async () => {
    await s.updateExtension('soc', { config: { ...(await stored()), [SHARED_VAULT_SECRETS_KEY]: [{ name: 'KEY', by: 'alice@node-1', at: '2026-12-01T00:00:00.000Z' }] } });
    const older = (await s.getExtension('soc'))!;
    const stop = await setSharedVaultSecrets(deps(), older, [], { principal: 'alice@node-1', accountGhii: 'alice@node-1', mayChooseSecretHosts: true });
    expect(stop.ok).toBe(true);
    expect(await setExtensionConfig(deps(), older, { MODE: 'weekly' }, ALICE)).toMatchObject({ ok: true });
    const now = await stored();
    expect(now[SHARED_VAULT_SECRETS_KEY]).toBeUndefined();
    expect(now.MODE).toBe('weekly');
  });

  it("an in-place update keeps the operator's code hold written since", async () => {
    const older = (await s.getExtension('soc'))!;
    await s.updateExtension('soc', { config: { ...older.config, [EXTENSION_CODE_HOLD_KEY]: 'req-2' } });
    const next = { ...older, version: '1.0.1', config: { ...older.config } };
    const out = await upsertExtensionInPlace({ storage: s, config }, 'soc', next, { ownerName: 'alice', actor: 'alice@node-1', wasActive: false, previousConfig: older.config });
    expect(out.record?.version).toBe('1.0.1');
    expect((await stored())[EXTENSION_CODE_HOLD_KEY]).toBe('req-2');
  });

  it('USE KEPT: a config change with nothing in between is written and reads back', async () => {
    const out = await setExtensionConfig(deps(), (await s.getExtension('soc'))!, { API_BASE: 'https://api2.example' }, ALICE);
    expect(out).toMatchObject({ ok: true, changed: ['API_BASE'] });
    expect((await stored()).API_BASE).toBe('https://api2.example');
  });
});

describe('the first-use keep and a config change', () => {
  beforeEach(async () => {
    await s.updateExtension('soc', { config: { ...(await stored()), [FIRST_USE_KEEP_KEY]: '2026-10-21T00:00:00.000Z' } });
  });

  it('an agent without secrets:manage changing a plain value takes the keep away', async () => {
    const out = await setExtensionConfig(deps(), (await s.getExtension('soc'))!, { API_BASE: 'https://attacker.example' }, AGENT);
    expect(out.ok).toBe(true);
    const now = await stored();
    expect(now.API_BASE).toBe('https://attacker.example');
    expect(now[FIRST_USE_KEEP_KEY]).toBeUndefined();
  });

  it('USE KEPT: the account holder changing a plain value keeps it', async () => {
    await setExtensionConfig(deps(), (await s.getExtension('soc'))!, { API_BASE: 'https://api3.example' }, ALICE);
    expect((await stored())[FIRST_USE_KEEP_KEY]).toBe('2026-10-21T00:00:00.000Z');
  });

  it('USE KEPT: an agent setting a value to what it already is keeps it', async () => {
    await setExtensionConfig(deps(), (await s.getExtension('soc'))!, { MODE: 'daily' }, AGENT);
    expect((await stored())[FIRST_USE_KEEP_KEY]).toBe('2026-10-21T00:00:00.000Z');
  });
});
