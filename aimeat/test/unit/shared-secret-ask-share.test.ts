/**
 * @file test/unit/shared-secret-ask-share.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operators' list of hosts asked about for a shared secret has room for every account:
 *   one account's calls to many hosts, through its agents too, leave another account's question a
 *   place, a question leaves the list after some days, and the refusal says that the operators were
 *   told only when they were. Over in-memory SQLite, through the text ctx.fetch throws
 *   (services/extension/internal/secret-authority.ts secretRefusalText).
 * @structure operator and refusal helpers · the cases
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/shared-secret-ask-share.test.ts
 * @version-history
 *   2026-12-24 — Initial (security review portion 53, F-bd11a4dd76).
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { secretRefusalText } from '../../src/services/extension/internal/secret-authority.js';
import { listOwnerNotificationRecords } from '../../src/services/notifications/sweeps.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';

const NODE_ID = 'aimeat-shared-ask-test';
const OPERATOR = `olga@${NODE_ID}`;
const at = new Date(Date.now() - 3_600_000).toISOString();
const DAY = 86_400_000;

let storage: SqliteStorage;
let config: AimeatConfig;

/** The refusal `who` reads when their call names a host nobody used `secret` with. */
const refused = (who: string, secret: string, host: string): Promise<string> => secretRefusalText({
  storage, config, caller: { gaii: who }, extension: { name: 'living-hooks', owner: 'system' } as never,
  extConfig: { allow_hosts: '' }, vaultOwnerGhii: who, extName: 'living-hooks',
}, { ok: false, reason: 'host', headerName: 'Authorization', secretName: secret, host, boundTo: [], firstUse: { shared: true } } as never);

/** The hosts the operator has a notice about for this secret. */
async function heard(secret: string): Promise<string[]> {
  const rows = await listOwnerNotificationRecords(storage, OPERATOR);
  return rows.map(r => r.value as { i18n?: { vars?: Record<string, string> } })
    .filter(v => v.i18n?.vars?.secret === secret).map(v => v.i18n!.vars!.host!);
}

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE_ID };
  await storage.createOwner({ name: 'olga', displayName: 'olga', publicKey: 'k', roles: ['owner', 'operator'], createdAt: at } as never);
});

afterEach(() => { vi.useRealTimers(); });

describe('the operators\' list of hosts asked about for a shared secret', () => {
  it('keeps room for another account after one account and its agents tried many hosts', async () => {
    const said: string[] = [];
    for (let i = 0; i < 60; i++) {
      said.push(await refused(i % 2 ? `mallory@${NODE_ID}` : `bot${i}#mallory@${NODE_ID}`, 'KEY_A', `h${i}.example.net`));
    }
    const tried = await heard('KEY_A');
    expect(tried.length).toBeGreaterThan(0);
    expect(tried.length).toBeLessThanOrEqual(5);
    const answer = await refused(`bob@${NODE_ID}`, 'KEY_A', 'api.weather.example');
    expect(await heard('KEY_A')).toContain('api.weather.example');
    expect(answer).toContain('The operators have been told');
    // Only the refusals that reached an operator say so, and the others say what to do.
    expect(said.filter(s => s.includes('The operators have been told'))).toHaveLength(tried.length);
    expect(said.at(-1)).toContain('The operators were not told');
    expect(said.at(-1)).toContain('Nothing was sent');
  });

  it('lets a question leave after some days, so the same account asks again', async () => {
    for (let i = 0; i < 25; i++) await refused(`carol@${NODE_ID}`, 'KEY_B', `old${i}.example.net`);
    const before = await heard('KEY_B');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 15 * DAY });
    const answer = await refused(`carol@${NODE_ID}`, 'KEY_B', 'new.example.net');
    expect(answer).toContain('The operators have been told');
    expect(await heard('KEY_B')).toHaveLength(before.length + 1);
  });

  it('kept: a host is asked about once, and a second account is told that the operators know', async () => {
    const first = await refused(`dave@${NODE_ID}`, 'KEY_C', 'api.shop.example');
    const second = await refused(`erin@${NODE_ID}`, 'KEY_C', 'api.shop.example');
    expect(first).toContain('The operators have been told');
    expect(second).toContain('The operators have been told');
    expect(await heard('KEY_C')).toEqual(['api.shop.example']);
  });
});
