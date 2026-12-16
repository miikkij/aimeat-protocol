/**
 * @file agent-directives.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite implementation for agent directives and owner-level agent defaults
 * @version-history
 *   2026-12-16 -- patchAgentDirectives: one statement that writes only the sections given (security
 *     review portion 20, F-19ece15f24).
 *   v1.0.0 -- 2026-05-21 -- Initial creation for Agent Dashboard Phase 1
 */

import type Database from 'better-sqlite3';
import type { AgentDirectivesRecord, OwnerAgentDefaults } from '../../../interface.js';
import type { AgentDirectivesSections } from '../../../repositories/agent-directives.repository.js';

// ── Helpers ──

function deserializeDirectives(row: Record<string, unknown>): AgentDirectivesRecord {
  const record: AgentDirectivesRecord = {
    agentGaii: row.agentGaii as string,
    purpose: row.purpose as string,
    rules: JSON.parse(row.rules as string),
    memoryAreas: JSON.parse(row.memoryAreas as string),
    resources: JSON.parse(row.resources as string),
    updatedAt: row.updatedAt as string,
  };
  if (row.budgetLimits) record.budgetLimits = JSON.parse(row.budgetLimits as string);
  return record;
}

function deserializeOwnerDefaults(row: Record<string, unknown>): OwnerAgentDefaults {
  const record: OwnerAgentDefaults = {
    ownerGaii: row.ownerGaii as string,
    rules: JSON.parse(row.rules as string),
    updatedAt: row.updatedAt as string,
  };
  if (row.defaultTokenBudget != null) record.defaultTokenBudget = row.defaultTokenBudget as number;
  if (row.defaultMemoryAreas) record.defaultMemoryAreas = JSON.parse(row.defaultMemoryAreas as string);
  return record;
}

// ── Agent Directives ──

export function getAgentDirectives(db: Database.Database, agentGaii: string): AgentDirectivesRecord | null {
  const row = db.prepare('SELECT * FROM agent_directives WHERE agentGaii = ?').get(agentGaii) as Record<string, unknown> | undefined;
  return row ? deserializeDirectives(row) : null;
}

export function upsertAgentDirectives(db: Database.Database, record: AgentDirectivesRecord): AgentDirectivesRecord {
  db.prepare(
    `INSERT INTO agent_directives (agentGaii, purpose, rules, memoryAreas, resources, budgetLimits, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(agentGaii) DO UPDATE SET
       purpose = excluded.purpose,
       rules = excluded.rules,
       memoryAreas = excluded.memoryAreas,
       resources = excluded.resources,
       budgetLimits = excluded.budgetLimits,
       updatedAt = excluded.updatedAt`
  ).run(
    record.agentGaii,
    record.purpose,
    JSON.stringify(record.rules),
    JSON.stringify(record.memoryAreas),
    JSON.stringify(record.resources),
    record.budgetLimits ? JSON.stringify(record.budgetLimits) : null,
    record.updatedAt,
  );
  return record;
}

/** The sections a save writes, as columns: the stored text of each one given. */
function sectionColumns(sections: AgentDirectivesSections): Array<[string, string | null]> {
  const cols: Array<[string, string | null]> = [];
  if (sections.purpose !== undefined) cols.push(['purpose', sections.purpose]);
  if (sections.rules !== undefined) cols.push(['rules', JSON.stringify(sections.rules)]);
  if (sections.memoryAreas !== undefined) cols.push(['memoryAreas', JSON.stringify(sections.memoryAreas)]);
  if (sections.resources !== undefined) cols.push(['resources', JSON.stringify(sections.resources)]);
  if (sections.budgetLimits !== undefined) cols.push(['budgetLimits', sections.budgetLimits ? JSON.stringify(sections.budgetLimits) : null]);
  return cols;
}

/** Write only the given sections, in one statement (the repository's patchAgentDirectives). */
export function patchAgentDirectives(db: Database.Database, agentGaii: string, sections: AgentDirectivesSections, updatedAt: string): AgentDirectivesRecord {
  const cols = sectionColumns(sections);
  const fresh: Record<string, string | null> = { purpose: '', rules: '[]', memoryAreas: '[]', resources: '[]', budgetLimits: null };
  for (const [c, v] of cols) fresh[c] = v;
  const set = [...cols.map(([c]) => `${c} = excluded.${c}`), 'updatedAt = excluded.updatedAt'].join(', ');
  db.prepare(
    `INSERT INTO agent_directives (agentGaii, purpose, rules, memoryAreas, resources, budgetLimits, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(agentGaii) DO UPDATE SET ${set}`,
  ).run(agentGaii, fresh.purpose, fresh.rules, fresh.memoryAreas, fresh.resources, fresh.budgetLimits, updatedAt);
  return getAgentDirectives(db, agentGaii)!;
}

export function deleteAgentDirectives(db: Database.Database, agentGaii: string): boolean {
  const result = db.prepare('DELETE FROM agent_directives WHERE agentGaii = ?').run(agentGaii);
  return result.changes > 0;
}

// ── Owner Agent Defaults ──

export function getOwnerAgentDefaults(db: Database.Database, ownerGaii: string): OwnerAgentDefaults | null {
  const row = db.prepare('SELECT * FROM owner_agent_defaults WHERE ownerGaii = ?').get(ownerGaii) as Record<string, unknown> | undefined;
  return row ? deserializeOwnerDefaults(row) : null;
}

export function upsertOwnerAgentDefaults(db: Database.Database, record: OwnerAgentDefaults): OwnerAgentDefaults {
  db.prepare(
    `INSERT INTO owner_agent_defaults (ownerGaii, rules, defaultTokenBudget, defaultMemoryAreas, updatedAt)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(ownerGaii) DO UPDATE SET
       rules = excluded.rules,
       defaultTokenBudget = excluded.defaultTokenBudget,
       defaultMemoryAreas = excluded.defaultMemoryAreas,
       updatedAt = excluded.updatedAt`
  ).run(
    record.ownerGaii,
    JSON.stringify(record.rules),
    record.defaultTokenBudget ?? null,
    record.defaultMemoryAreas ? JSON.stringify(record.defaultMemoryAreas) : '[]',
    record.updatedAt,
  );
  return record;
}
