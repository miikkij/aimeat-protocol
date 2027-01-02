/**
 * @file src/storage/providers/postgres-kysely/methods/seller-names-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres SQL that takes an erased account's name out of the addresses in other people's
 *   records: the product and the app of a usage row, the lines of an event list, and the app a fork was
 *   made from. What a row becomes is decided in ../../../erased-seller-names.ts. Runs inside the caller's
 *   transaction. The event lines and the forks are locked in one order and only then does the caller say
 *   since when a new holder has the name (`whoNow`). The SQLite twin is sqlite/repos/seller-names-erasure.ts.
 * @structure renameSellerInUsageDb(db, name, ghiis, pseudonym, before) · eraseEventNamesDb(db, name, ghiis, whoNow) ·
 *   eraseForkSourcesDb(db, name, ghiis, whoNow)
 * @usage touched += await renameSellerInUsageDb(db, name, ghiis, pseudonym, null);
 * @version-history
 *   v1.1.0 — 2027-01-02 — The app that made a call for another person (`meta.app`).
 *   v1.0.0 — 2026-12-26 — Initial (Jouni; security review U3-3, U3-4).
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import type { ErasedNames } from '../../../erased-names.js';
import {
  APP_USAGE_TABLES, EVENT_TABLES, SELLER_USAGE_TABLES, eventPatterns, eventWithoutParty, sellerPrefixes, usageWithoutSeller, type SellerSide,
} from '../../../erased-seller-names.js';

/** Who the erased account is, asked after the rows are locked, with their number. */
type WhoNow = (rows: number) => Promise<{ who: ErasedNames }>;

/**
 * The seller's name in the usage rows of everybody, before a time or every one when `before` is null. A
 * summary counts a whole day or hour, so only one that ended before that time is taken. The caller ran
 * stopUsageRunsDb first in the same transaction. Returns the rows touched.
 */
export async function renameSellerInUsageDb(db: Kysely<DB>, name: string, ghiis: string[], pseudonym: string, before: string | null): Promise<number> {
  const own = `${name}/`;
  const names = sql`(left(t."appId", ${own.length}::int) = ${own} OR ${sql.join(sellerPrefixes(name).map(p => sql`left(t."coordinate", ${p.length}::int) = ${p}`), sql` OR `)})`;
  let touched = 0;
  for (const t of SELLER_USAGE_TABLES) {
    const table = sql.table(t.pg);
    const time = before === null ? sql`TRUE` : t.at === 'ts' ? sql`t."ts" < ${before}` : sql`t."bucket" < left(${before}::text, length(t."bucket"))`;
    const { rows } = await sql<SellerSide>`SELECT DISTINCT t."surface", t."coordinate", t."appId", t."counterpartyGhii" FROM ${table} AS t WHERE ${names} AND ${time}`.execute(db);
    if (t.at === 'ts') {
      const acted = await sql`UPDATE ${table} AS t SET "meta" = jsonb_set(t."meta", '{app}', to_jsonb(${pseudonym}::text || substr(t."meta"->>'app', ${own.length}::int)))
        WHERE left(t."meta"->>'app', ${own.length}::int) = ${own} AND ${time}`.execute(db);
      touched += Number(acted.numAffectedRows ?? 0);
    }
    const map = rows.flatMap(r => { const left = usageWithoutSeller(r, name, ghiis, pseudonym); return left ? [{ r, left }] : []; });
    if (!map.length) continue;
    const column = (pick: (m: typeof map[number]) => string) => sql`${map.map(pick)}::text[]`;
    const r = await sql`UPDATE ${table} AS t SET "coordinate" = m.nc, "appId" = m.na
      FROM unnest(${column(m => m.r.surface)}, ${column(m => m.r.coordinate)}, ${column(m => m.r.appId)}, ${column(m => m.r.counterpartyGhii)}, ${column(m => m.left.coordinate)}, ${column(m => m.left.appId)})
        AS m(s, c, a, p, nc, na)
      WHERE t."surface" = m.s AND t."coordinate" = m.c AND t."appId" = m.a AND t."counterpartyGhii" = m.p AND ${time}`.execute(db);
    touched += Number(r.numAffectedRows ?? 0);
  }
  for (const t of APP_USAGE_TABLES) {
    const r = await sql`UPDATE ${sql.table(t.pg)} SET "appId" = ${pseudonym} || substr("appId", ${own.length}::int)
      WHERE left("appId", ${own.length}::int) = ${own} AND ${before === null ? sql`TRUE` : sql`"ts" < ${before}`}`.execute(db);
    touched += Number(r.numAffectedRows ?? 0);
  }
  return touched;
}

/** The account's name in the event lists of everybody. Returns the rows touched. */
export async function eraseEventNamesDb(db: Kysely<DB>, name: string, ghiis: string[], whoNow: WhoNow): Promise<number> {
  const like = eventPatterns(name, ghiis);
  const actors = ghiis.flatMap(g => [g, `%#${g.replace(/[\\%_]/g, m => `\\${m}`)}`]);
  let touched = 0;
  for (const t of EVENT_TABLES) {
    const { rows } = await sql<{ id: string; at: string; actorGaii: string; subject: string; link: string; data: unknown }>`
      SELECT "id", "at", "actorGaii", "subject", "link", "data" FROM ${sql.table(t.pg)}
      WHERE concat_ws(' ', "actorGaii", "subject", "link", "data"::text) ILIKE ANY(${like.any}::text[])
        AND ("data"::text ILIKE ANY(${like.data}::text[]) OR "subject" ILIKE ANY(${like.subject}::text[]) OR "link" LIKE ANY(${like.link}::text[])
         OR "actorGaii" LIKE ANY(${actors}::text[]))
      ORDER BY "id" FOR UPDATE`.execute(db);
    const { who } = await whoNow(rows.length);
    const next = rows.flatMap(r => { const left = eventWithoutParty(r, who); return left ? [{ id: r.id, left }] : []; });
    if (!next.length) continue;
    const column = (pick: (n: typeof next[number]) => string) => sql`${next.map(pick)}::text[]`;
    await sql`UPDATE ${sql.table(t.pg)} AS t SET "actorGaii" = m.actor, "subject" = m.subject, "link" = m.link, "data" = m.data::jsonb
      FROM unnest(${column(n => n.id)}, ${column(n => n.left.actorGaii)}, ${column(n => n.left.subject)}, ${column(n => n.left.link)}, ${column(n => JSON.stringify(n.left.data))})
        AS m(id, actor, subject, link, data)
      WHERE t."id" = m.id`.execute(db);
    touched += next.length;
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
export async function eraseForkSourcesDb(db: Kysely<DB>, name: string, ghiis: string[], whoNow: WhoNow): Promise<number> {
  const nodes = ghiis.map(g => g.slice(g.lastIndexOf('@') + 1));
  const actors = ghiis.flatMap(g => { const own = g.replace(/[\\%_]/g, m => `\\${m}`); return [own, `%#${own}`]; });
  const app = `${name}/`;
  const source = sql`(t."manifest"->'forkedFrom'->>'owner' = ${name} AND (t."manifest"->'forkedFrom'->>'node' IS NULL OR t."manifest"->'forkedFrom'->>'node' = ANY(${nodes}::text[])))`;
  const publisher = sql`(t."manifest"->>'publishedBy' LIKE ANY(${actors}::text[]) AND t."manifest"->>'publishedBy' <> t."ownerGaii")`;
  const byApp = sql`(left(t."manifest"->>'publishedByApp', ${app.length}::int) = ${app})`;
  let touched = 0;
  for (const [table, own] of [['App', 'createdAt'], ['AppDraft', 'updatedAt']] as const) {
    const { rows } = await sql<{ id: string; at: Date; own: Date; source: boolean | null; publisher: boolean | null; byApp: boolean | null }>`SELECT t."id", t.${sql.ref(own)} AS "own",
        COALESCE((SELECT min(a."createdAt") FROM "App" AS a WHERE a."ownerGaii" = t."ownerGaii" AND a."filename" = t."filename"), t.${sql.ref(own)}) AS "at",
        ${source} AS "source", ${publisher} AS "publisher", ${byApp} AS "byApp"
      FROM ${sql.table(table)} AS t WHERE ${source} OR ${publisher} OR ${byApp} ORDER BY t."id" FOR UPDATE OF t`.execute(db);
    const { who } = await whoNow(rows.length);
    const left = rows.map(r => ({ id: r.id, source: r.source === true && who.within(r.at), publisher: r.publisher === true && who.within(r.own), byApp: r.byApp === true && who.within(r.own) }))
      .filter(r => r.source || r.publisher || r.byApp);
    const change = async (key: 'source' | 'publisher' | 'byApp', path: string, value: ReturnType<typeof sql>) => {
      const ids = left.filter(r => r[key]).map(r => r.id);
      if (ids.length) await sql`UPDATE ${sql.table(table)} SET "manifest" = jsonb_set("manifest", ${path}::text[], to_jsonb(${value})) WHERE "id" = ANY(${ids}::text[])`.execute(db);
    };
    await change('source', '{forkedFrom,owner}', sql`${who.pseudonym}::text`);
    await change('publisher', '{publishedBy}', sql`${who.pseudonym}::text`);
    await change('byApp', '{publishedByApp}', sql`${who.pseudonym}::text || substr("manifest"->>'publishedByApp', ${app.length}::int)`);
    touched += left.length;
  }
  return touched;
}
