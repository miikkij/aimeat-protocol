/**
 * @file src/config/account-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one account may do on a node whose people do not know each other: how many people
 *   it may write to for the first time in a day, whether more than one message may wait with a person
 *   who has not accepted it, and whether a person and all their agents and apps share one quota.
 *
 *   Also how many agents one account may have, and what each account may spend of the node's AI key in a
 *   month. An operator can give one account other numbers (services/quota-record/own-limits.ts).
 *
 *   Every default keeps what a node did before the setting existed; a consumer node gets others
 *   (config/node-mode.ts).
 * @structure AccountLimitsConfig · accountLimitDefaults()
 * @usage interface AimeatConfig extends AccountLimitsConfig { … }; return { ...accountLimitDefaults(), … };
 * @version-history
 *   v1.2.0 — 2026-12-29 — agents.wait_for_computer_hours (phase 8).
 *   v1.1.0 — 2026-12-27 — agents.max_per_account and ai.node_key_account_monthly_usd (phase 6).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5).
 */

export interface AccountLimitsConfig {
  /**
   * messages.new_people_per_day: how many people who have not accepted the sender one account may write
   * to in a UTC day, the person and all their agents and apps counted together
   * (services/message/account-limits.ts). Code default 0: no limit.
   */
  messagesNewPeoplePerDay: number;
  /** messages.new_account_people_per_day: the same for a new account. Code default 0: the limit above. */
  messagesNewAccountPeoplePerDay: number;
  /** messages.new_account_days: how many days an account is new for the limit above. Code default 7. */
  messagesNewAccountDays: number;
  /**
   * messages.one_until_accepted: one message of an account waits with a person who has not accepted it,
   * and the next one is refused before anything is stored. Code default false.
   */
  messagesOneUntilAccepted: boolean;
  /**
   * quota.per_account: memory, files and the key count of a person and all their agents and apps count
   * against ONE quota (services/quota-record/account-scope.ts). Code default false: each has a quota of its own.
   */
  quotaPerAccount: boolean;
  /**
   * agents.max_per_account: how many agents one account may have (services/agent/agent-limit.ts). An
   * agent that exists is never taken away. Code default 0: no limit.
   */
  agentsMaxPerAccount: number;
  /**
   * ai.node_key_account_monthly_usd: what the calls of one account may cost the node's key in a
   * calendar month (UTC), before its allowance is used (services/ai/allowance.ts). Code default 0: no
   * monthly amount, and the allowance alone decides.
   */
  aiNodeKeyAccountMonthlyUsd: number;
  /**
   * agents.wait_for_computer_hours: how many hours a workflow step waits for the computer of its agent
   * when that is switched off (services/workflow/internal/computer-wait.ts). Code default 0: the step
   * fails when the agent has not answered in five minutes.
   */
  agentsWaitForComputerHours: number;
}

function whole(raw: string | undefined, fallback: number, max: number): number {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isInteger(n) && n >= 0 && n <= max ? n : fallback;
}

function amount(raw: string | undefined, fallback: number, max: number): number {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= max ? n : fallback;
}

export function accountLimitDefaults(env: NodeJS.ProcessEnv = process.env): AccountLimitsConfig {
  return {
    messagesNewPeoplePerDay: whole(env.AIMEAT_MESSAGES_NEW_PEOPLE_PER_DAY, 0, 10_000),
    messagesNewAccountPeoplePerDay: whole(env.AIMEAT_MESSAGES_NEW_ACCOUNT_PEOPLE_PER_DAY, 0, 10_000),
    messagesNewAccountDays: whole(env.AIMEAT_MESSAGES_NEW_ACCOUNT_DAYS, 7, 365),
    messagesOneUntilAccepted: env.AIMEAT_MESSAGES_ONE_UNTIL_ACCEPTED === 'true',
    quotaPerAccount: env.AIMEAT_QUOTA_PER_ACCOUNT === 'true',
    agentsMaxPerAccount: whole(env.AIMEAT_AGENTS_MAX_PER_ACCOUNT, 0, 100_000),
    agentsWaitForComputerHours: whole(env.AIMEAT_AGENTS_WAIT_FOR_COMPUTER_HOURS, 0, 720),
    aiNodeKeyAccountMonthlyUsd: amount(env.AIMEAT_AI_NODE_KEY_ACCOUNT_MONTHLY_USD, 0, 100_000),
  };
}
