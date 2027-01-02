/**
 * @file src/storage/providers/sqlite/repos/seller-names-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite SQL that takes an erased account's name out of the addresses in other people's
 *   records: the product and the app of a usage row, the lines of an event list, and the app a fork was
 *   made from. What a row becomes is decided in ../../../erased-seller-names.ts. Runs inside the caller's
 *   transaction, with no await between a read and its write. The PostgreSQL twin is
 *   postgres-kysely/methods/seller-names-erasure.ts.
 * @structure renameSellerInUsage(db, name, ghiis, pseudonym, before) · eraseEventNames(db, name, ghiis, who) ·
 *   eraseForkSources(db, name, ghiis, who)
 * @usage touched += renameSellerInUsage(db, name, ghiis, pseudonym, null);
 * @version-history
 *   v1.1.0 — 2027-01-02 — The app that made a call for another person (`meta.app`).
 *   v1.0.0 — 2026-12-26 — Initial (Jouni; security review U3-3, U3-4).
 */
import type Database from 'better-sqlite3';
import type { ErasedNames } from '../../../erased-names.js';
import {
  APP_USAGE_TABLES, EVENT_TABLES, SELLER_USAGE_TABLES, eventPatterns, eventWithoutParty, sellerPrefixes, usageWithoutSeller, type SellerSide,
} from '../../../erased-seller-names.js';
import { logger } from '../../../../utils/logger.js';

type Db = Database.Database;

/**
 * The seller's name in the usage rows of everybody, before a time or every one when `before` is null. A
 * summary counts a whole day or hour, so only one that ended before that time is taken. The caller ran
 * stopUsageRuns first in the same transaction. Returns the rows touched.
 */
export function renameSellerInUsage(db: Db, name: string, ghiis: string[], pseudonym: string, before: string | null): number {
  const own = `${name}/`;
  const prefixes = sellerPrefixes(name);
  let touched = 0;
  for (const t of SELLER_USAGE_TABLES) {
    const older = t.at === 'ts' ? 't.ts < @before' : 't.bucket < substr(@before, 1, length(t.bucket))';
    const time = `(@before IS NULL OR ${older})`;
    // Every prefix holds `<name>/`, so the first two tests alone pass over the rows of everybody else.
    const holds = '(instr(t.appId, @own) > 0 OR instr(t.coordinate, @own) > 0)';
    const names = `${holds} AND (substr(t.appId, 1, length(@own)) = @own OR ${prefixes.map((_, i) => `substr(t.coordinate, 1, length(@p${i})) = @p${i}`).join(' OR ')})`;
    const params = { before, own, ...Object.fromEntries(prefixes.map((p, i) => [`p${i}`, p])) };
    const found = db.prepare(`SELECT DISTINCT surface, coordinate, appId, counterpartyGhii FROM ${t.sqlite} AS t WHERE ${names} AND ${time}`).all(params) as SellerSide[];
    if (t.at === 'ts') {
      const app = "CASE WHEN instr(t.meta, '\"app\"') > 0 AND json_valid(t.meta) THEN json_extract(t.meta, '$.app') END";
      touched += db.prepare(`UPDATE ${t.sqlite} AS t SET meta = json_set(t.meta, '$.app', @pseudonym || substr(${app}, length(@own))) WHERE substr(${app}, 1, length(@own)) = @own AND ${time}`)
        .run({ pseudonym, own, before }).changes;
    }
    const map = found.flatMap(r => {
      const left = usageWithoutSeller(r, name, ghiis, pseudonym);
      return left ? [[r.surface, r.coordinate, r.appId, r.counterpartyGhii, left.coordinate, left.appId]] : [];
    });
    if (!map.length) continue;
    touched += db.prepare(`WITH m AS MATERIALIZED (SELECT value->>0 AS s, value->>1 AS c, value->>2 AS a, value->>3 AS p, value->>4 AS nc, value->>5 AS na FROM json_each(@map))
      UPDATE ${t.sqlite} AS t SET coordinate = m.nc, appId = m.na FROM m
      WHERE ${holds} AND t.surface = m.s AND t.coordinate = m.c AND t.appId = m.a AND t.counterpartyGhii = m.p AND ${time}`).run({ before, own, map: JSON.stringify(map) }).changes;
  }
  for (const t of APP_USAGE_TABLES) {
    touched += db.prepare(`UPDATE ${t.sqlite} SET appId = @pseudonym || substr(appId, length(@own)) WHERE substr(appId, 1, length(@own)) = @own AND (@before IS NULL OR ts < @before)`)
      .run({ pseudonym, own, before }).changes;
  }
  return touched;
}

/** The value of an event's data; a text that is no JSON stays as it is and names nobody. */
export function eventDataOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    logger.warn('owner-erasure: the data of an account event is no JSON and stays as it is');
    return null;
  }
}

/** The account's name in the event lists of everybody. Returns the rows touched. */
export function eraseEventNames(db: Db, name: string, ghiis: string[], who: ErasedNames): number {
  const like = eventPatterns(name, ghiis);
  const actors = ghiis.flatMap(g => [g, `%#${g.replace(/[\\%_]/g, m => `\\${m}`)}`]);
  // An account whose profile is gone has no identity to look for as the actor, so the list can be empty.
  const any = (column: string, patterns: string[]): string => patterns.map(() => `${column} LIKE ? ESCAPE '\\'`).join(' OR ') || '0';
  let touched = 0;
  for (const t of EVENT_TABLES) {
    const rows = db.prepare(`SELECT id, at, actorGaii, subject, link, data FROM ${t.sqlite} WHERE (${any("actorGaii || ' ' || subject || ' ' || link || ' ' || data", like.any)})
      AND (${any('data', like.data)} OR ${any('subject', like.subject)} OR ${any('link', like.link)} OR ${any('actorGaii', actors)})`)
      .all(...like.any, ...like.data, ...like.subject, ...like.link, ...actors) as Array<{ id: string; at: string; actorGaii: string; subject: string; link: string; data: string }>;
    const write = db.prepare(`UPDATE ${t.sqlite} SET actorGaii = ?, subject = ?, link = ?, data = ? WHERE id = ?`);
    for (const r of rows) {
      const data = eventDataOf(r.data);
      const left = eventWithoutParty({ ...r, data }, who);
      if (left) touched += write.run(left.actorGaii, left.subject, left.link, left.data === data ? r.data : JSON.stringify(left.data), r.id).changes;
    }
  }
  return touched;
}

/**
 * The account in the manifests of other people's apps and drafts: the source of a fork, who published the
 * version (a fork keeps its source's publisher, and an account may publish for another), and the app that
 * published it. A fork was made when its first version was, which is what tells the erased account's app
 * from a later holder's; a publisher counts from the version itself. A source of another node keeps its
 * name. Returns the rows touched.
 */
export function eraseForkSources(db: Db, name: string, ghiis: string[], who: ErasedNames): number {
  const nodes = ghiis.map(g => g.slice(g.lastIndexOf('@') + 1));
  const app = `${name}/`;
  const named = (identity: unknown): boolean => typeof identity === 'string' && ghiis.some(g => identity === g || identity.endsWith(`#${g}`));
  // Every manifest that names the account holds the name, so the first test passes over the others.
  const find = (table: 'apps' | 'app_drafts', own: string) => db.prepare(`SELECT t.rowid AS id, ${own} AS own,
      COALESCE((SELECT min(a.createdAt) FROM apps AS a WHERE a.ownerGaii = t.ownerGaii AND a.filename = t.filename), ${own}) AS at,
      json_extract(t.manifest, '$.forkedFrom.owner') AS source, json_extract(t.manifest, '$.forkedFrom.node') AS node,
      nullif(json_extract(t.manifest, '$.publishedBy'), t.ownerGaii) AS publisher, json_extract(t.manifest, '$.publishedByApp') AS byApp
    FROM ${table} AS t WHERE instr(t.manifest, ?) > 0 AND json_valid(t.manifest)`)
    .all(name) as Array<{ id: number; own: string; at: string; source: unknown; node: string | null; publisher: unknown; byApp: unknown }>;
  let touched = 0;
  for (const [table, own] of [['apps', 't.createdAt'], ['app_drafts', 't.updatedAt']] as const) {
    for (const r of find(table, own)) {
      const next: string[] = [];
      if (r.source === name && (r.node === null || nodes.includes(r.node)) && who.within(r.at)) next.push('$.forkedFrom.owner', who.pseudonym);
      if (named(r.publisher) && who.within(r.own)) next.push('$.publishedBy', who.pseudonym);
      if (typeof r.byApp === 'string' && r.byApp.startsWith(app) && who.within(r.own)) next.push('$.publishedByApp', `${who.pseudonym}/${r.byApp.slice(app.length)}`);
      if (next.length) touched += db.prepare(`UPDATE ${table} SET manifest = json_set(manifest, ${next.map(() => '?').join(', ')}) WHERE rowid = ?`).run(...next, r.id).changes;
    }
  }
  return touched;
}
