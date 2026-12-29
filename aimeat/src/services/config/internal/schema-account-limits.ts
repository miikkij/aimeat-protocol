/**
 * @file src/services/config/internal/schema-account-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config rows of the limits of one account (config/account-limits.ts). Spread into
 *   config-schema.ts, which is at the line ceiling.
 * @structure ACCOUNT_LIMIT_CONFIG_FIELDS
 * @usage import { ACCOUNT_LIMIT_CONFIG_FIELDS } from './internal/schema-account-limits.js';
 * @version-history
 *   v1.2.0 — 2026-12-29 — agents.wait_for_computer_hours (phase 8).
 *   v1.1.0 — 2026-12-27 — agents.max_per_account and ai.node_key_account_monthly_usd (phase 6).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5).
 */
import type { AccountLimitsConfig } from '../../../config/account-limits.js';
import type { ConfigFieldShape } from '../field-def.js';

const wholeUpTo = (max: number) => (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;

export const ACCOUNT_LIMIT_CONFIG_FIELDS: ConfigFieldShape<keyof AccountLimitsConfig>[] = [
  { key: 'messagesNewPeoplePerDay', dotPath: 'messages.new_people_per_day', envVar: 'AIMEAT_MESSAGES_NEW_PEOPLE_PER_DAY', type: 'number', validate: wholeUpTo(10_000), immutable: false, description: 'How many people who have not accepted the sender one account may write to in a day (UTC). A person, their agents and their apps count together, and so do a broadcast and a group invitation. An answer, a message to an accepted contact and a message to support are not counted. 0: no limit', range: '0-10000' },
  { key: 'messagesNewAccountPeoplePerDay', dotPath: 'messages.new_account_people_per_day', envVar: 'AIMEAT_MESSAGES_NEW_ACCOUNT_PEOPLE_PER_DAY', type: 'number', validate: wholeUpTo(10_000), immutable: false, description: 'The same number for an account younger than messages.new_account_days. 0: a new account has the number above', range: '0-10000' },
  { key: 'messagesNewAccountDays', dotPath: 'messages.new_account_days', envVar: 'AIMEAT_MESSAGES_NEW_ACCOUNT_DAYS', type: 'number', validate: wholeUpTo(365), immutable: false, description: 'How many days an account counts as new for messages.new_account_people_per_day. 0: no account is new', range: '0-365' },
  { key: 'messagesOneUntilAccepted', dotPath: 'messages.one_until_accepted', envVar: 'AIMEAT_MESSAGES_ONE_UNTIL_ACCEPTED', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false, description: 'On: one message of an account waits with a person who has not accepted it, and the next one is refused until the person answers or accepts. The sender does not learn whether the person blocked them or has not answered. Off: every message is stored and waits. Support always takes messages' },
  { key: 'quotaPerAccount', dotPath: 'quota.per_account', envVar: 'AIMEAT_QUOTA_PER_ACCOUNT', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false, description: 'On: a person and all their agents and apps share one memory quota, one file quota and one key limit. An account that is over keeps everything it has, and stores more when it has deleted enough. Off: the person and each agent have a quota of their own' },
  { key: 'agentsMaxPerAccount', dotPath: 'agents.max_per_account', envVar: 'AIMEAT_AGENTS_MAX_PER_ACCOUNT', type: 'number', validate: wholeUpTo(100_000), immutable: false, description: 'How many agents one account may have. A new one past it is refused, and the agents the account has stay. The chat agent, the app agent and the agents of your operator services are not counted, and an operator account has no limit. The connections of an account\'s own computers have the same number, counted by themselves. 0: no limit', range: '0-100000' },
  { key: 'agentsWaitForComputerHours', dotPath: 'agents.wait_for_computer_hours', envVar: 'AIMEAT_AGENTS_WAIT_FOR_COMPUTER_HOURS', type: 'number', validate: wholeUpTo(720), immutable: false, description: 'How many hours a workflow step waits when the computer of its agent is switched off. The task stays with the agent and starts when the computer connects, the time limit of the step does not run meanwhile, and the workflow does not start a second run beside the one that waits, unless it allows parallel runs. A step of a stopped or deleted agent does not wait. 0: the step fails when the agent has not answered in five minutes', range: '0-720' },
  { key: 'aiNodeKeyAccountMonthlyUsd', dotPath: 'ai.node_key_account_monthly_usd', envVar: 'AIMEAT_AI_NODE_KEY_ACCOUNT_MONTHLY_USD', type: 'float', validate: v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100_000, immutable: false, description: 'What the AI calls of one account may cost this node\'s key in a calendar month (UTC), in US dollars. It is used before the account\'s allowance, what is left of it does not move to the next month, and when both are used ai.node_key_when_spent decides. An account of another node has none. 0: no monthly amount', range: '0-100000' },
];
