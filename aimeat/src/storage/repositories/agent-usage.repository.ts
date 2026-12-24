/**
 * @file agent-usage.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Repository interface for the agent LLM usage ledger (LEDGER / TARGET-016):
 *   append-only per-call usage events + upsert-incremented daily aggregates. Raw events
 *   are the source of truth (billing audit, TARGET-019); daily rows are a derived rollup
 *   the UI reads so aggregate queries stay fast as raw volume grows.
 * @structure
 *   - appendUsageEvent(event)     -- append one immutable usage event (source of truth)
 *   - incrementUsageDaily(delta)  -- upsert-increment the daily aggregate row
 *   - queryUsageDaily(filter)     -- read daily aggregates, owner-scoped
 *   - listUsageEvents(filter)     -- read raw events for per-run drill-down, owner-scoped
 * @usage
 *   import type { AgentUsageRepository } from './repositories/agent-usage.repository.js';
 * @version-history
 *   v1.2.0 -- 2026-12-23 -- sumUsageEvents: an owner's events summed per run or per capability by the
 *     database (security review portion 43, F-43e65d13fa).
 *   v1.1.0 -- 2026-12-05 -- summarizeUsageRegions: calls of a span by provider and region (privacy proof).
 *   v1.0.0 -- 2026-07-10 -- Initial creation for LEDGER TARGET-016 substrate
 */

import type {
  AgentUsageEvent,
  AgentUsageDailyRecord,
  UsageDailyFilter,
  UsageEventFilter,
  UsageEventGroup,
  AdminUsageDailyFilter,
  UsageRegionFilter,
  UsageRegionRow,
} from '../interface.js';

export interface AgentUsageRepository {
  appendUsageEvent(event: AgentUsageEvent): Promise<void>;
  incrementUsageDaily(delta: AgentUsageDailyRecord): Promise<void>;
  queryUsageDaily(filter: UsageDailyFilter): Promise<AgentUsageDailyRecord[]>;
  listUsageEvents(filter: UsageEventFilter): Promise<AgentUsageEvent[]>;
  /**
   * The owner's events the filter admits, summed per run (the newest run first) or per capability (the
   * highest cost first) by the database. `limit` bounds the groups that are answered, never the events
   * that are summed. `groupCount` and `calls` are of everything the filter admits.
   */
  sumUsageEvents(by: 'run' | 'capability', filter: UsageEventFilter): Promise<{ groups: UsageEventGroup[]; groupCount: number; calls: number }>;
  /**
   * OPERATOR-ONLY: daily aggregates across ALL owners in a date range (not owner-scoped).
   * The calling route MUST enforce the operator role — this method applies no caller restriction.
   */
  queryUsageDailyAllOwners(filter: AdminUsageDailyFilter): Promise<AgentUsageDailyRecord[]>;
  /**
   * Model calls of a span grouped by provider and region, with the count of calls that carried
   * content at or above a classification rank (the privacy proof). With `ownerGhii` it is that
   * owner's calls; without it every owner's, which is OPERATOR-ONLY: the caller enforces the role.
   */
  summarizeUsageRegions(filter: UsageRegionFilter): Promise<UsageRegionRow[]>;
}
