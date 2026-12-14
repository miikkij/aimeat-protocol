/**
 * @file test/unit/mcp-egress-budget-drain.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The classification check of a call to an attached MCP server sends a call unchecked
 *   when the rule time budget is spent (services/classification/mcp-egress.ts, a decision recorded on
 *   2026-12-05), and the agent the check restricts can spend that budget itself (secaudit 2026-12,
 *   F-eddbbc17b6): it adds a slow detection rule to its owner's policy, which applies at once because
 *   it only tightens, sends calls of filler text that use up the account's minute, and a call holding
 *   a password then goes out unchecked. The case is marked `it.fails`: it records the open question for
 *   the owner and turns red if the decision changes. The designed use beside it stays green.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-egress-budget-drain.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (secaudit 2026-12, F-eddbbc17b6, proven; the owner decides).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import { leaveToMcpServer } from '../../src/services/classification/mcp-egress.js';
import { resetRegexBudgets } from '../../src/services/classification/detect.js';
import { writePolicy } from '../../src/services/classification/policy-admin.js';
import type { LabelActor } from '../../src/services/classification/labels.js';
import { hideFromAiOnNode } from './classification-fixtures.js';

const N = 'unit-node';
const ALICE = `alice@${N}`;
const BOT = `bot#${ALICE}`;
const on = { classificationMode: 'all' as const, nodeId: N } as unknown as AimeatConfig;
const PASSWORD = 'the report is ready. password: hunter2-unit';
const bot: LabelActor = { principal: BOT, ownerGhii: ALICE, ownerName: 'alice', kind: 'ai', roles: ['agent'] };

describe('the MCP egress check and a rule time budget its caller spends (F-eddbbc17b6)', () => {
  let storage: SqliteStorage;
  const ask = (args: Record<string, unknown>) =>
    leaveToMcpServer({ storage, config: on }, { caller: BOT, ownerInPerson: false, scopes: ['mcp:use'], server: 'jira', tool: 'create_issue', args });

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    resetRegexBudgets();
    await hideFromAiOnNode(storage, N);
    await storage.createAgent({
      name: 'bot', owner: 'alice', gaii: BOT, capabilities: [], publicKey: 'pk', trustScore: 0, morselBalance: 0,
      createdAt: '2026-12-14T00:00:00.000Z', lastSeen: '2026-12-14T00:00:00.000Z', defaultScopes: ['*'],
    });
  });
  afterEach(() => { storage.close(); resetRegexBudgets(); });

  it('stops a password the policy hides from AI, as designed', async () => {
    expect(await ask({ body: PASSWORD })).toMatchObject({ stopped: true, code: 'CLASSIFIED' });
  });

  it.fails('still stops it after the agent spent the account\'s rule time with a slow rule of its own', async () => {
    // A tightening, so it applies at once with no person's approval (policy-admin.ts).
    const slow = { id: 'slow', name: 'Slow', kind: 'regex', pattern: 'a.*a.*z', flags: '', minLabel: 'luottamuksellinen', enabled: true };
    expect(await writePolicy({ storage, config: on }, bot, 'owner', null, { rules: [slow] })).toMatchObject({ applied: true });
    await ask({ filler: 'a'.repeat(200_000) });
    expect(await ask({ body: PASSWORD })).toMatchObject({ stopped: true, code: 'CLASSIFIED' });
  }, 60_000);
});
