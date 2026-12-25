/**
 * @file agent-onboarding.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Repository interface for agent onboarding records (Hello Integration)
 * @version-history
 *   2026-12-25 -- updateOnboarding takes null, which clears an optional field (security review portion 58).
 *   v1.2.0 -- 2026-11-09 -- getOnboardingMany: the home state read one record per agent (80 reads at
 *     79 agents, one round trip each on PostgreSQL).
 *   v1.1.0 -- 2026-09-09 -- listOnboardingByOwner deleted: no caller.
 *   v1.0.0 -- 2026-05-23 -- Initial creation for Agent Integration Phase B
 */

import type { AgentOnboardingPatch, AgentOnboardingRecord } from '../interface.js';

export interface AgentOnboardingRepository {
  createOnboarding(record: AgentOnboardingRecord): Promise<AgentOnboardingRecord>;
  getOnboarding(agentGaii: string): Promise<AgentOnboardingRecord | null>;
  /** The onboarding records of many agents in one read; an agent without one is absent from the list. */
  getOnboardingMany(agentGaiis: readonly string[]): Promise<AgentOnboardingRecord[]>;
  /** Undefined keeps a stored field and null clears it; `readinessOverride` is cleared by naming it with no value too. */
  updateOnboarding(agentGaii: string, updates: AgentOnboardingPatch): Promise<AgentOnboardingRecord | null>;
  deleteOnboarding(agentGaii: string): Promise<boolean>;
  listOnboardingByStatus(status: string): Promise<AgentOnboardingRecord[]>;
}
