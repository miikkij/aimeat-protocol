/**
 * @file agent-directives.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Repository interface for agent directives and owner-level agent defaults
 * @version-history
 *   2026-12-16 -- patchAgentDirectives: writes only the sections given, in one statement, so two saves
 *     of different sections at once both stay (security review portion 20, F-19ece15f24).
 *   v1.0.0 -- 2026-05-21 -- Initial creation for Agent Dashboard Phase 1
 */

import type { AgentDirectivesRecord, OwnerAgentDefaults } from '../interface.js';

/** The sections of an agent's directives one save writes; a section left out keeps its stored value. */
export type AgentDirectivesSections = Partial<Pick<AgentDirectivesRecord, 'purpose' | 'rules' | 'memoryAreas' | 'resources'>>
  & { budgetLimits?: AgentDirectivesRecord['budgetLimits'] | null };

export interface AgentDirectivesRepository {
  getAgentDirectives(agentGaii: string): Promise<AgentDirectivesRecord | null>;
  upsertAgentDirectives(record: AgentDirectivesRecord): Promise<AgentDirectivesRecord>;
  /**
   * Write the given sections of an agent's directives and nothing else, in one statement: a new
   * record takes the defaults ('' and []) for the sections left out, an existing one keeps them.
   * `budgetLimits: null` clears the limits. Returns the record as stored after the write.
   */
  patchAgentDirectives(agentGaii: string, sections: AgentDirectivesSections, updatedAt: string): Promise<AgentDirectivesRecord>;
  deleteAgentDirectives(agentGaii: string): Promise<boolean>;

  getOwnerAgentDefaults(ownerGaii: string): Promise<OwnerAgentDefaults | null>;
  upsertOwnerAgentDefaults(record: OwnerAgentDefaults): Promise<OwnerAgentDefaults>;
}
