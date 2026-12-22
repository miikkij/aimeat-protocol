/**
 * @file src/storage/providers/postgres-kysely/methods/agent-profile.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The conditional write of an agent's owner-managed fields on PostgreSQL ("Agent"). Mirrors
 *   the SQLite method of the same file name: one UPDATE whose WHERE names every field as the caller
 *   read it, so of two writers that read the same agent one writes and the other is told.
 * @structure agentProfileMethods — updateAgentProfileIf
 * @usage Object.assign(PostgresKyselyStorage.prototype, agentProfileMethods) in ../index.ts
 * @version-history
 *   v1.0.1 — 2026-12-22 — An empty text compares equal with none, as on SQLite.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, two confirmed changes side by side).
 */
import { sql, type Kysely } from 'kysely';
import type { AgentProfileState } from '../../../repositories/agent.repository.js';
import type { DB } from '../db-types.js';
import { dbError, scopeListIs } from '../helpers.js';

/** Only `db` is used here; importing the storage class from ../index.js would be an import cycle. */
type Db = { db: Kysely<DB> };

const COLUMNS = ['displayName', 'description', 'mode', 'tags', 'defaultScopes', 'clearance'] as const;

/** The condition that one column still holds what the caller read. A row with no mode reads as interactive. */
function columnIs(column: typeof COLUMNS[number], expected: string | readonly string[] | null) {
  if (column === 'tags' || column === 'defaultScopes') return scopeListIs(column, Array.isArray(expected) ? expected : []);
  if (column === 'mode') return sql<boolean>`COALESCE(${sql.ref('mode')}, 'interactive') = ${expected}::text`;
  // An empty text and none are one value.
  return sql<boolean>`COALESCE(${sql.ref(column)}, '') = COALESCE(${expected}::text, '')`;
}

export const agentProfileMethods = {
  async updateAgentProfileIf(this: Db, gaii: string, expected: AgentProfileState, next: AgentProfileState): Promise<boolean> {
    // A field nobody names is not in the SET. With none, the row is written with its own id, so the
    // answer still says whether the conditions hold.
    const data: Record<string, unknown> = Object.fromEntries(COLUMNS.filter(c => next[c] !== undefined).map(c => [c, next[c]]));
    try {
      let q = this.db.updateTable('Agent').set((Object.keys(data).length ? data : { gaii }) as never).where('gaii', '=', gaii);
      for (const c of COLUMNS) {
        const held = expected[c];
        if (held !== undefined) q = q.where(columnIs(c, held));
      }
      const r = await q.executeTakeFirst();
      return Number(r.numUpdatedRows ?? 0) > 0;
    } catch (err) { throw dbError('updateAgentProfileIf', err); }
  },
};
