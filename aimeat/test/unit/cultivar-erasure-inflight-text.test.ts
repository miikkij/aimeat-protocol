/**
 * @file test/unit/cultivar-erasure-inflight-text.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A first offer of a Cultivar part that is in flight when its account is erased: the
 *   version's text is stored (accounts.write #1), the erasure runs, and the card write
 *   (accounts.write #2) is refused ACCOUNT_GONE. The text of the erased person must not stay under the
 *   node's system identity (change-prover, security review portion 71).
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 pnpm exec vitest run test/unit/cultivar-erasure-inflight-text.test.ts
 * @version-history
 *   2026-12-26 — Initial (change-prover).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { offerPart } from '../../src/services/cultivar/service.js';
import { textRecordKey, cultivarOwner } from '../../src/services/cultivar/internal/store.js';
import { hashOf } from '../../src/services/cultivar/marks.js';

const NODE = 'node-test';
let raw: Storage;
let config: AimeatConfig;

async function account(name: string, createdAt = new Date().toISOString()): Promise<void> {
  await raw.createOwner({ name, displayName: name, publicKey: `pk-${name}-${createdAt}`, roles: ['owner'], createdAt } as never);
  await raw.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt, updatedAt: createdAt } as never);
}

const TEXT = 'export function secretCode() {\n  return "alice private part";\n}';

beforeEach(async () => {
  raw = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  await account('alice', '2026-12-01T00:00:00.000Z');
});
afterEach(() => { (raw as unknown as SqliteStorage).close(); });

describe('an offer in flight when its account is erased', () => {
  it('leaves no text of the erased person under the system identity', async () => {
    let holds = 0;
    // The erasure lands between the two held writes of offerPart: after the text, before the card.
    const storage = new Proxy(raw, {
      get(target, prop, recv) {
        if (prop === 'withAccounts') {
          return async (accounts: readonly string[], work: () => Promise<unknown>) => {
            holds++;
            if (holds === 2) await eraseOwner(raw, NODE, 'alice', config);
            return (target as unknown as { withAccounts: (a: readonly string[], w: () => Promise<unknown>) => Promise<unknown> }).withAccounts(accounts, work);
          };
        }
        const v = Reflect.get(target, prop, recv);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as Storage;
    const alice = callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, NODE, raw);
    const card = {
      name: 'inflight-part', job: 'Reads a thing.', use: 'general' as const, use_when: 'When a thing is read.',
      not_when: 'Never for other things.', entry_points: ['secretCode()'], origin: { note: 'cut from an app' }, reach: 'own' as const,
    };
    await expect(offerPart({ storage, config }, alice, { part: card, text: TEXT, run: false }))
      .rejects.toMatchObject({ code: 'ACCOUNT_GONE' });
    expect(holds).toBe(2);
    // The erasure has run; the erased person's code must not remain.
    const left = await raw.getMemory(cultivarOwner(config), textRecordKey('inflight-part', hashOf(TEXT)));
    expect(left).toBeNull();
  });
});
