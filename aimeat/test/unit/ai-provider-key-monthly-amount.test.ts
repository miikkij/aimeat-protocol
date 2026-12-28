/**
 * @file test/unit/ai-provider-key-monthly-amount.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A provider whose key is the operator's (an environment variable) on a node that gives each
 *   account an AI amount per month: an account whose own amount is 0, and a visitor from another node,
 *   have no amount, so the key does not pay for them (services/ai/allowance.ts nodeKeyStanding).
 *   Use kept: on a node with no monthly amount and no starter such a provider is open for everybody; an
 *   account with the node's amount or its own has what is left of it; the operator's daily limits decide
 *   in the 'limits' mode.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-provider-key-monthly-amount.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { nodeKeyStanding } from '../../src/services/ai/allowance.js';
import { setAccountLimits } from '../../src/services/operator/account-limits.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'aimeat-provider-month-001';
const OPERATOR = `carol@${NODE}`;
let storage: Storage;

const cfg = (monthly: number, over: Partial<AimeatConfig> = {}): AimeatConfig => ({
  ...loadConfig({}).config, nodeId: NODE, chatFreeAllowanceUsd: 0, aiNodeKeyWhenSpent: 'refuse', aiNodeKeyAccountMonthlyUsd: monthly, ...over,
}) as AimeatConfig;

const own = async (config: AimeatConfig, who: string, usd: number) => {
  const out = await setAccountLimits({ storage, config }, { operatorGhii: OPERATOR, actorGaii: OPERATOR }, who, { ai_monthly_usd: usd });
  expect(out.ok).toBe(true);
};

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const name of ['alice', 'bob', 'carol']) await standingAccount(storage, name);
});

describe('the operator\'s provider key on a node with a monthly amount', () => {
  it.each(['provider', 'decide-test'] as const)('an account whose own amount is 0 is not paid for (%s)', async (key) => {
    const config = cfg(5);
    await own(config, 'alice', 0);
    for (const readOnly of [false, true]) {
      const standing = await nodeKeyStanding(storage, config, `alice@${NODE}`, key, { readOnly });
      expect(standing).toMatchObject({ mayPay: false, reason: 'allowance-spent', remainingUsd: 0 });
      expect(standing.unlimited).toBeUndefined();
    }
    // Its agent spends in its name, so it has the same answer.
    expect((await nodeKeyStanding(storage, config, `helper#alice@${NODE}`, key)).mayPay).toBe(false);
  });

  it('a visitor from another node is not paid for', async () => {
    expect(await nodeKeyStanding(storage, cfg(5), 'alice@other-node', 'provider')).toMatchObject({ mayPay: false, reason: 'allowance-spent' });
  });

  it('use kept: an account with the node\'s amount, or a larger one of its own, has what is left of it', async () => {
    const config = cfg(5);
    await own(config, 'alice', 20);
    expect(await nodeKeyStanding(storage, config, `bob@${NODE}`, 'provider')).toMatchObject({ mayPay: true, remainingUsd: 5, headroomUsd: 5 });
    expect(await nodeKeyStanding(storage, config, `alice@${NODE}`, 'provider')).toMatchObject({ mayPay: true, remainingUsd: 20 });
  });

  it('use kept: a node with no monthly amount and no starter keeps the provider open for everybody', async () => {
    const config = cfg(0);
    for (const who of [`bob@${NODE}`, `helper#bob@${NODE}`, 'alice@other-node']) {
      expect(await nodeKeyStanding(storage, config, who, 'provider'), who).toMatchObject({ mayPay: true, unlimited: true });
    }
  });

  it('use kept: in the limits mode the daily limits decide for the account whose amount is 0', async () => {
    const config = cfg(5, { aiNodeKeyWhenSpent: 'limits', aiNodeKeyAccountDailyUsd: 1, aiNodeKeyNodeDailyUsd: 10 });
    await own(config, 'alice', 0);
    expect(await nodeKeyStanding(storage, config, `alice@${NODE}`, 'provider')).toMatchObject({ mayPay: true, headroomUsd: 1 });
  });
});
