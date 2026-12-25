/**
 * @file src/storage/providers/sqlite/repos/eco-app-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite SQL for the ecosystem apps an account connected: they go as its agents go. The
 *   account deletion (deleteOwner in methods/identity.ts), the start step and the operator's decision on
 *   a held name (repos/held-names.ts) call this one function. A free function over the connection,
 *   like the other erasure repos, so there is no import cycle through the provider class; the
 *   per-identity cascade is handed in by the caller, which owns it. The Postgres twin is
 *   deleteEcosystemAppsDb in its methods/identity-erasure.ts.
 * @structure removedAppIdentities(db, owner, known) · deleteEcosystemApps(db, owner, geais, cascade, opts)
 * @usage deleteEcosystemApps(this.db, name, geais, g => this.cascadeDeleteAgentData(g), { everyRecipe: true });
 * @version-history
 *   2026-12-25 — An account deletion also takes what the apps the person removed earlier left (security
 *     review portion 54). They are looked for in every column the deletion settles
 *     (storage/removed-app-columns.ts), not only in five tables (change-prover).
 *   v1.0.0 — 2026-09-26 — What deleteOwner did for the ecosystem apps inline.
 *   v1.0.1 — 2026-10-05 — deleteOwner is in methods/identity.ts now (secaudit 2026-10, M8).
 */
import type Database from 'better-sqlite3';
import { partyIdentities } from '../../../erased-party.js';
import { REMOVED_APP_COLUMNS } from '../../../removed-app-columns.js';

/**
 * The identities `eco:<app>#<owner>@<node>` that hold something or are named somewhere and are not in
 * `known`: the apps the owner removed, whose stored data stays on purpose. The name of a deleted account
 * is released, so what is left under it would pass to an app of the next holder.
 */
export function removedAppIdentities(db: Database.Database, owner: string, known: readonly string[] = []): string[] {
  const ghiis = (db.prepare('SELECT ghii FROM ghiis WHERE ownerName = ?').all(owner) as { ghii: string }[]).map(r => r.ghii);
  // 'eco;' is the first text after every one that starts with 'eco:', so a key index is read. The
  // tables and columns come from the fixed list, never from a caller.
  const lookup = db.prepare(REMOVED_APP_COLUMNS.map(({ sqlite, column, sqliteColumn }) => {
    const c = sqliteColumn ?? column;
    return `SELECT ${c} AS id FROM ${sqlite} WHERE ${c} >= 'eco:' AND ${c} < 'eco;' AND ${c} LIKE @like ESCAPE '\\'`;
  }).join(' UNION '));
  const out = new Set<string>();
  for (const like of partyIdentities(owner, ghiis).suffixPatterns) {
    for (const r of lookup.all({ like }) as { id: string }[]) if (!known.includes(r.id)) out.add(r.id);
  }
  return [...out];
}

/**
 * What each app holds under its own identity (`eco:<app>#<owner>@<node>`) goes through `cascade`, then
 * its record with the key pinned at its first connection, then the automation recipes set for it.
 * Every credential of an app stops with its record (auth/middleware.ts ecosystemAppGone). The work and
 * the ledger lines that name an app are settled by the caller, beside the account's.
 *
 * `everyRecipe` deletes every recipe of the owner, apps never connected included, and what the apps
 * they removed left, as the account deletion does; without it only these apps go. `removed`: those
 * apps, when the caller has looked them up. Returns the number of records deleted.
 */
export function deleteEcosystemApps(
  db: Database.Database, owner: string, geais: string[], cascade: (geai: string) => void,
  opts: { everyRecipe?: boolean; removed?: string[] } = {},
): number {
  const marks = geais.map(() => '?').join(', ');
  const apps = geais.length
    ? db.prepare(`SELECT geai, app FROM ecosystem_apps WHERE owner = ? AND geai IN (${marks})`).all(owner, ...geais) as { geai: string; app: string }[]
    : [];
  for (const a of apps) cascade(a.geai);
  const del = db.prepare('DELETE FROM ecosystem_apps WHERE owner = ? AND geai = ?');
  for (const a of apps) del.run(owner, a.geai);
  if (opts.everyRecipe) {
    for (const geai of opts.removed ?? removedAppIdentities(db, owner)) cascade(geai);
    db.prepare('DELETE FROM eco_automation_recipes WHERE owner = ?').run(owner);
  } else {
    const recipe = db.prepare('DELETE FROM eco_automation_recipes WHERE owner = ? AND app = ?');
    for (const a of apps) recipe.run(owner, a.app);
  }
  return apps.length;
}
