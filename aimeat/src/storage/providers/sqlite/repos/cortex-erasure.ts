/**
 * @file src/storage/providers/sqlite/repos/cortex-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite SQL for the cortexes an erased account installed. deleteOwner (methods/identity.ts)
 *   calls it inside its own transaction, after the per-identity passes and the actions published
 *   under the bare account name. A free function over the connection, like the other erasure repos,
 *   so there is no import cycle through the provider class. The rule is ../../../erased-cortex.ts; the
 *   Postgres twin is deleteInstalledCortexesDb in its methods/identity-erasure.ts.
 * @structure deleteInstalledCortexes(db, name, ghiis, opts)
 * @usage deleteInstalledCortexes(this.db, name, ghiiRows.map(r => r.ghii));
 * @version-history
 *   v1.4.0 — 2026-12-28 — The plain name an erased `<account>/<name>` answered is written down as freed too
 *     (security review portions 85 and 86, F-3).
 *   v1.3.0 — 2026-12-26 — The prompts and ontologies an operator's activation stored under the operator go too.
 *   v1.2.0 — 2026-10-29 — Each bare cortex name deleted is written down as freed (`freed:<pseudonym>`):
 *     free for the next install, and the apps that loaded it ask their owner first (secaudit2026oct26
 *     round 8c, services/cortex-holder-change.ts).
 *   v1.1.1 — 2026-10-05 — deleteOwner is in methods/identity.ts now (secaudit 2026-10, M8).
 *   v1.1.0 — 2026-09-26 — `names`, for the operator's decision on a held name (repos/held-names.ts);
 *     the start step and that decision call this same function.
 *   v1.0.0 — 2026-09-26 — Initial: an account deletion takes the cortexes it installed (secaudit
 *     2026-09, R4 "found": the cortex record).
 */
import type Database from 'better-sqlite3';
import { partyIdentities, erasedPartyPseudonym } from '../../../erased-party.js';
import { erasedCortexParts, freedPlainNames, shortNamesOf } from '../../../erased-cortex.js';
import { invalidateSchemaLockCache } from '../../../schema-lock-cache.js';
import { FREED_RELEASE_PREFIX, isFreedRelease, type NamedRecord } from '../../../types/component-versions.js';

/**
 * Take the cortexes an erased account installed off the node, with what their activation made.
 *
 * The per-identity passes have run, so what sat under the person's GHII and agents is gone already.
 * What is left is found by each record: the actions under the identity it names; and, where one of
 * the person's principals wrote them (the bare name, or `…#name@node`, an ecosystem app of theirs
 * included), the schema locks, the boards with their posts and subscriptions, and the prompt,
 * ontology and seed records. Then the lib files, the kept versions, the dependency edges and the
 * records go. Returns the number of records deleted.
 *
 * SQLite LIKE has no escape character unless it is named, so each pattern names the backslash.
 *
 * `names` limits it to those cortexes: the ones older than the account that holds the name now, when
 * the operator decides they were a previous holder's.
 */
export function deleteInstalledCortexes(
  db: Database.Database, name: string, ghiis: string[], opts: { names?: string[] } = {},
): number {
  if (opts.names && opts.names.length === 0) return 0;
  const only = opts.names ? ` AND name IN (${opts.names.map(() => '?').join(', ')})` : '';
  const rows = db.prepare(`SELECT name, activationArtifacts, installedAt, nameSince FROM cortex_extensions WHERE installedBy = ?${only}`)
    .all(name, ...(opts.names ?? [])) as { name: string; activationArtifacts: string; installedAt: string; nameSince: string | null }[];
  if (rows.length === 0) return 0;

  const { exact, suffixPatterns } = partyIdentities(name, ghiis);
  // `<column> IN (…) OR <column> LIKE … ESCAPE '\'`, with its parameters: one of the person's principals.
  const theirs = (column: string): { sql: string; params: string[] } => ({
    sql: `(${[`${column} IN (${exact.map(() => '?').join(', ')})`, ...suffixPatterns.map(() => `${column} LIKE ? ESCAPE '\\'`)].join(' OR ')})`,
    params: [...exact, ...suffixPatterns],
  });
  const marks = (list: string[]) => list.map(() => '?').join(', ');

  let locks = 0;
  for (const row of rows) {
    const parts = erasedCortexParts(row.activationArtifacts);
    if (parts.actionIds.length) {
      const by = theirs('providerGaii');
      const provider = parts.actionProvider ? 'providerGaii = ? OR ' : '';
      db.prepare(`DELETE FROM actions WHERE id IN (${marks(parts.actionIds)}) AND (${provider}${by.sql})`)
        .run(...parts.actionIds, ...(parts.actionProvider ? [parts.actionProvider] : []), ...by.params);
    }
    if (parts.schemaKeys.length) {
      const by = theirs('lockedBy');
      locks += db.prepare(`DELETE FROM schemas WHERE keyPattern IN (${marks(parts.schemaKeys)}) AND ${by.sql}`)
        .run(...parts.schemaKeys, ...by.params).changes;
    }
    if (parts.boardIds.length) {
      const by = theirs('ownerGaii');
      const boards = db.prepare(`SELECT id FROM boards WHERE id IN (${marks(parts.boardIds)}) AND ${by.sql}`)
        .all(...parts.boardIds, ...by.params) as { id: string }[];
      for (const b of boards) {
        db.prepare('DELETE FROM board_posts WHERE boardId = ?').run(b.id);
        db.prepare('DELETE FROM board_subscriptions WHERE boardId = ?').run(b.id);
        db.prepare('DELETE FROM boards WHERE id = ?').run(b.id);
      }
    }
    if (parts.memoryKeys.length) {
      const by = theirs('ownerGaii');
      db.prepare(`DELETE FROM memory WHERE key IN (${marks(parts.memoryKeys)}) AND ${by.sql}`)
        .run(...parts.memoryKeys, ...by.params);
    }
    if (parts.ownKeys.length && parts.partsHolders.length) {
      db.prepare(`DELETE FROM memory WHERE key IN (${marks(parts.ownKeys)}) AND ownerGaii IN (${marks(parts.partsHolders)})`)
        .run(...parts.ownKeys, ...parts.partsHolders);
    }
    db.prepare('DELETE FROM cortex_lib_files WHERE extName = ?').run(row.name);
    db.prepare("DELETE FROM component_versions WHERE kind = 'cortex' AND name = ?").run(row.name);
    db.prepare("DELETE FROM dependency_edges WHERE fromKind = 'cortex' AND fromRef = ?").run(row.name);
  }
  const drop = db.prepare('DELETE FROM cortex_extensions WHERE installedBy = ? AND name = ?');
  let removed = 0;
  for (const row of rows) removed += drop.run(name, row.name).changes;
  // Each plain name these answered is written down as freed, under a pseudonym no account matches: it stays
  // free for the next install, and the apps that loaded this library ask their owner before they load the
  // next holder's (services/cortex/holder-change.ts; secaudit2026oct26 round 8c).
  const shorts = shortNamesOf(rows.map(r => r.name));
  const left = shorts.flatMap(s => db.prepare('SELECT name, installedAt, nameSince FROM cortex_extensions WHERE name = @s OR substr(name, -length(@s) - 1) = \'/\' || @s')
    .all({ s }) as NamedRecord[]);
  const retired = db.prepare("SELECT holder FROM released_component_names WHERE kind = 'cortex' AND name = ?");
  const bare = freedPlainNames(rows, left, new Set(shorts.filter(s => {
    const row = retired.get(s) as { holder: string } | undefined;
    return !!row && !isFreedRelease(row);
  })));
  if (bare.length) {
    const holder = `${FREED_RELEASE_PREFIX}${erasedPartyPseudonym()}`;
    const releasedAt = new Date().toISOString();
    const release = db.prepare(`INSERT INTO released_component_names (kind, name, holder, releasedAt) VALUES ('cortex', ?, ?, ?)
       ON CONFLICT (kind, name) DO UPDATE SET holder = excluded.holder, releasedAt = excluded.releasedAt`);
    for (const n of bare) release.run(n, holder, releasedAt);
  }
  // Every memory write reads the schema locks from a process cache, which a delete refreshes.
  if (locks > 0) invalidateSchemaLockCache();
  return removed;
}
