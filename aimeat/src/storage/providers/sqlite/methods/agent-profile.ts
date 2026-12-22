/**
 * @file src/storage/providers/sqlite/methods/agent-profile.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The conditional write of an agent's owner-managed fields on SQLite (agents). Mirrors the
 *   PostgreSQL method of the same file name: read, test and write in one immediate transaction with no
 *   await between them, so of two writers that read the same agent one writes and the other is told.
 * @structure agentProfileMethods — updateAgentProfileIf
 * @usage Object.assign(SqliteStorage.prototype, agentProfileMethods) in ../index.ts
 * @version-history
 *   v1.0.1 — 2026-12-22 — An empty text compares equal with none, as on PostgreSQL.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, two confirmed changes side by side).
 */
import type Database from 'better-sqlite3';
import type { AgentProfileState } from '../../../repositories/agent.repository.js';
import { sameScopeList } from '../../../scope-list.js';

/** Only `db` is used here; importing the storage class from ../index.js would be an import cycle. */
type Db = { db: Database.Database };
type Row = Record<keyof AgentProfileState, string | null>;

const COLUMNS = ['displayName', 'description', 'mode', 'tags', 'defaultScopes', 'clearance'] as const;
const isList = (c: keyof AgentProfileState): c is 'tags' | 'defaultScopes' => c === 'tags' || c === 'defaultScopes';

export const agentProfileMethods = {
  async updateAgentProfileIf(this: Db, gaii: string, expected: AgentProfileState, next: AgentProfileState): Promise<boolean> {
    return this.db.transaction(() => {
      const row = this.db.prepare(`SELECT ${COLUMNS.join(', ')} FROM agents WHERE gaii = ?`).get(gaii) as Row | undefined;
      if (!row) return false;
      for (const c of COLUMNS) {
        if (expected[c] === undefined) continue;
        const holds = isList(c)
          ? sameScopeList(row[c] ? JSON.parse(row[c]) as string[] : null, expected[c] ?? [])
          // An empty text and none are one value, and an agent with no stored mode is interactive.
          : c === 'mode' ? (row[c] ?? 'interactive') === expected[c] : (row[c] || null) === (expected[c] || null);
        if (!holds) return false;
      }
      const set = COLUMNS.filter(c => next[c] !== undefined);
      if (!set.length) return true;
      this.db.prepare(`UPDATE agents SET ${set.map(c => `${c} = ?`).join(', ')} WHERE gaii = ?`)
        .run(...set.map(c => (isList(c) ? JSON.stringify(next[c]) : next[c])), gaii);
      return true;
    }).immediate();
  },
};
