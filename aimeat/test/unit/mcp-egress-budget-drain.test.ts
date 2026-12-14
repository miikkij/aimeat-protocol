/**
 * @file test/unit/mcp-egress-budget-drain.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The classification check of a call to an attached MCP server sends a call unchecked
 *   when the rule time budget is spent (services/classification/mcp-egress.ts, a decision recorded on
 *   2026-12-05). The agent the check restricts could spend that budget itself (secaudit 2026-12,
 *   F-eddbbc17b6): it adds a slow detection rule to its owner's policy, which applies at once because
 *   it only tightens, sends calls of filler text that use up the account's minute, and a call holding
 *   a password then went out unchecked. Since the decision of 2026-12-14 the rules an agent or app
 *   added run on a budget of their own (rule-authors.ts): the agent spends only that one, its own rule
 *   is what goes unchecked, and the node's rule still stops the password. Red on the old code.
 *   A second decision of 2026-12-14 runs the node's and the person's rules outside the minute budget
 *   for a call that leaves: filler on a loaded machine, or a node that is busy, no longer sends the
 *   password unchecked (both cases red on v1.2.0 of mcp-egress.ts). The time still counts for the
 *   account, so its written items wait as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-egress-budget-drain.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-14 — The busy-node case expects the password stopped (it was sent and marked);
 *     a case for filler on a loaded machine; a case that written items still wait.
 *   v1.1.1 — 2026-12-14 — The busy-node case spends the thread CPU clock too, which the rule budgets
 *     count since detect.ts charges CPU time.
 *   v1.1.0 — 2026-12-14 — The case is a normal test (it was `it.fails`), with a read that the agent's
 *     own budget was spent; a use-kept case for a node that is busy.
 *   v1.0.0 — 2026-12-14 — Initial (secaudit 2026-12, F-eddbbc17b6, proven; the owner decides).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import { leaveToMcpServer } from '../../src/services/classification/mcp-egress.js';
import { resetRegexBudgets, runRules } from '../../src/services/classification/detect.js';
import { DEFAULT_LABELS, defaultPolicy } from '../../src/services/classification/defaults.js';
import { NODE_POLICY_KEY } from '../../src/services/classification/policy.js';
import { writePolicy, readPolicy } from '../../src/services/classification/policy-admin.js';
import { memoryTarget, type LabelActor } from '../../src/services/classification/labels.js';
import { HIDDEN_LABEL, hideFromAiOnNode } from './classification-fixtures.js';

const N = 'unit-node';
const ALICE = `alice@${N}`;
const BOT = `bot#${ALICE}`;
const on = { classificationMode: 'all' as const, nodeId: N } as unknown as AimeatConfig;
const PASSWORD = 'the report is ready. password: hunter2-unit';
const bot: LabelActor = { principal: BOT, ownerGhii: ALICE, ownerName: 'alice', kind: 'ai', roles: ['agent'] };
const AT = '2026-12-14T00:00:00.000Z';
/** The default labels with the highest one hidden from AI, as hideFromAiOnNode sets them. */
const hiddenTop = DEFAULT_LABELS.map(l => ({ ...l, name: { ...l.name }, ...(l.id === HIDDEN_LABEL ? { aiVisibility: 'hidden' as const } : {}) }));
const knownPassword = { id: 'known-password', name: 'Known password', kind: 'keyword', pattern: 'hunter2-unit', flags: '', minLabel: HIDDEN_LABEL, enabled: true };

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
  afterEach(() => { vi.restoreAllMocks(); storage.close(); resetRegexBudgets(); });

  it('stops a password the policy hides from AI, as designed', async () => {
    expect(await ask({ body: PASSWORD })).toMatchObject({ stopped: true, code: 'CLASSIFIED' });
  });

  it('still stops it after the agent spent the rule time of a slow rule of its own', async () => {
    // The node's rule here is one keyword rule, which runs outside the regex time limit's sandbox: the
    // five default regex rules cost tens of milliseconds a pass each on a busy machine, so filler text
    // alone would spend the account's minute, and the case would prove the machine's load.
    await storage.setMemory({
      key: NODE_POLICY_KEY, ownerGaii: `system@${N}`, value: { policy: { labels: hiddenTop, rules: [knownPassword] }, history: [], proposal: null },
      visibility: 'private', tags: ['classification-policy'], ttlHours: null, version: 2, createdAt: AT, updatedAt: AT,
    });
    // A tightening, so it applies at once with no person's approval (policy-admin.ts).
    const slow = { id: 'slow', name: 'Slow', kind: 'regex', pattern: 'a.*a.*z', flags: '', minLabel: 'luottamuksellinen', enabled: true };
    expect(await writePolicy({ storage, config: on }, bot, 'owner', null, { rules: [slow] })).toMatchObject({ applied: true });
    await ask({ filler: 'a'.repeat(200_000) });
    expect(await ask({ body: PASSWORD })).toMatchObject({ stopped: true, code: 'CLASSIFIED', rules: ['known-password'] });
    // The budget the agent spent is its own: its rule no longer runs, so text only it matches goes marked.
    expect(await ask({ body: 'a a z' })).toEqual({ stopped: false, unchecked: true });
    // The node marked the rule as the agent's when it was written.
    const view = await readPolicy({ storage, config: on }, { ...bot, kind: 'human', roles: ['owner'], principal: ALICE }, 'owner');
    expect((view.stored as { rules: Array<{ addedBy?: string }> }).rules[0]!.addedBy).toBe(BOT);
  }, 60_000);

  /**
   * Each rule costs `ms`, on the wall clock and on the thread CPU clock the budgets are charged with
   * (detect.ts threadCpuMs reads the CPU clock twice per rule, so each reading moves it by `ms`).
   */
  function everyRuleCosts(ms: number): void {
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += ms));
    let cpuMicros = 0;
    vi.spyOn(process, 'threadCpuUsage').mockImplementation(() => ({ user: (cpuMicros += ms * 1000), system: 0 }));
  }
  const everyPassCostsASecond = (): void => everyRuleCosts(1000);

  it('stops it when the node itself is busy: the node\'s and the person\'s rules run outside the minute budget', async () => {
    // Other accounts used up the node's minute of rule time. Until the decision of 2026-12-14 the
    // call then went out marked unchecked; a call that leaves now runs those rules all the same.
    everyPassCostsASecond();
    for (let i = 0; i < 20; i++) {
      const who = `user${i}@${N}`;
      runRules(defaultPolicy(), memoryTarget(who, 'notes'), 'text', { budgetKey: who });
    }
    vi.restoreAllMocks();
    expect(await ask({ body: PASSWORD })).toMatchObject({ stopped: true, code: 'CLASSIFIED' });
  });

  it('stops it after filler calls on a loaded machine spent the account\'s minute', async () => {
    // A loaded machine: each rule costs 100 ms, under the item's limit, and ten filler calls spend
    // the account's 3 seconds of the minute.
    everyRuleCosts(100);
    for (let i = 0; i < 10; i++) await ask({ filler: 'plain words '.repeat(100) });
    expect(runRules(defaultPolicy(), memoryTarget(ALICE, 'notes'), 'text', { budgetKey: ALICE }).deferred).toBe(true);
    const result = await ask({ body: PASSWORD });
    vi.restoreAllMocks();
    expect(result).toMatchObject({ stopped: true, code: 'CLASSIFIED' });
  });

  it('the egress time still counts for the account, so its written items wait as before', async () => {
    everyRuleCosts(100);
    for (let i = 0; i < 10; i++) await ask({ filler: 'plain words '.repeat(100) });
    // The classifier of a written item keeps the budget: the account's minute is spent, the item waits.
    const run = runRules(defaultPolicy(), memoryTarget(ALICE, 'notes'), PASSWORD, { budgetKey: ALICE });
    vi.restoreAllMocks();
    expect(run.deferred).toBe(true);
  });
});
