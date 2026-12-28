/**
 * @file src/storage/providers/postgres-kysely/methods/ai-provenance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres+Kysely implementation of the addressable AI provenance store (TARGET-058).
 *   Four methods, no update and no delete: a provenance record is an attributable statement about a
 *   specific set of bytes, so a correction is a NEW record about the new bytes.
 *
 *   PUBLIC MEANS "SOMETHING PUBLIC POINTS AT IT". There is no visibility column on the record; the
 *   predicate below is the single expression of that rule for this provider, and both the detection
 *   lookup and publiclyLinkedProvenanceIds() are built from it so the two can never disagree.
 *
 *   The hash lookup applies the predicate IN SQL rather than in the route. That is not a performance
 *   choice — it means a third party's non-public row never enters the process at all on the
 *   anonymous detection path, so there is nothing there to leak by a later mistake.
 * @structure aiProvenanceMethods — createAiProvenance · getAiProvenance · getAiProvenanceMany ·
 *   findAiProvenanceByHash · publiclyLinkedProvenanceIds · aiProvenanceFacets · listAiProvenance
 * @usage merged onto PostgresKyselyStorage.prototype in ../index.ts
 * @version-history
 *   2026-12-28 — The icon or the screenshot of an app does not make its record public while the app's settings
 *     keep it from everybody (security review portion 87).
 *   2026-12-28 — The same for a decided file, and for the parts of a decided skill, knowledge package, data
 *     package or organism (security review portion 85, H-6).
 *   2026-12-27 — An item of a closed account, or one a moderator decided against, does not make its record
 *     public (consumer accounts phase 5).
 *   2026-12-26 — The record of an app only its owner opens, and of its legal pages, is not public by that app.
 *   v1.17.0 — 2026-12-24 — createAiProvenance takes an account hold (account-hold.ts; security review, item 51.4a).
 *   v1.16.0 — 2026-12-24 — One hash lookup from the two of security review portions 38 and 51: the order and the
 *     limit per account of portion 51, with `{ items, total }` of portion 38.
 *   v1.15.0 — 2026-12-24 — pseudonymiseAiProvenance, for records stored beside an account erasure. No
 *     migration (security review portion 51, change-prover).
 *   v1.14.0 — 2026-12-23 — The hash lookup and the share candidates of a hash answer when each account's
 *     first record was stored. No migration (security review portion 51, change-prover).
 *   v1.13.0 — 2026-12-23 — The hash lookup and the share candidates of a hash are ordered by what this
 *     node observed and stored, with a limit per account; countAiProvenanceByHash. No migration
 *     (security review portion 51, F-e2e0461187).
 *   v1.12.0 — 2026-12-23 — findAiProvenanceByHash orders by what the node observed and by its own creation
 *     time, gives each account a share of the page, and answers the total. fileProvenanceIds(): the
 *     candidates for the record of a served page (security review portion 38, F-74c14f4119). No
 *     migration: the lookups read the contentHash and the StorageFile aiProvenanceId indexes.
 *   v1.12.0 — 2026-12-23 — aiProvenanceActivity counts an agent's own run statistics as not public
 *     (RUN_STATISTICS): they made every agent one that publishes.
 *   v1.11.1 — 2026-11-28 — aiProvenanceFacets and aiProvenanceActivity build their statement inside
 *     withoutJit, so it runs on the transaction with JIT off. Built before, it took a second pooled
 *     connection per call, and 20 calls at once exhausted the pool (secaudit2026nov26).
 *   v1.11.0 — 2026-11-26 — listAiProvenance({ before }): a keyset page, ordered by generatedAt and then
 *     id, for a reader that walks every record (the owner export, which took 108 s on offsets).
 *   v1.10.0 — 2026-11-26 — aiProvenanceActivity(): counts by principal, pipeline, model, public and
 *     reviewed, in one statement with JIT off.
 *   v1.9.0 — 2026-11-26 — workspaceProvenanceLinks({ scan: { keyPrefixes } }): a scan of the named
 *     workspaces only, so a report's scan reads the workspaces whose share is open.
 *   v1.8.0 — 2026-11-26 — listAiProvenance({ facts, noTotal }): the rows of named fact combinations,
 *     and a read without the count statement. The statements that evaluate the public test over a
 *     whole population (facets, the public lists, the share scan) run with JIT off (withoutJit).
 *   v1.7.0 — 2026-10-28 — listAiProvenance({ publicOnly }): public records, reviewed or not.
 *   v1.6.0 — 2026-10-16 — workspaceProvenanceLinks({ scan }): every workspace share candidate of one
 *     owner or the node since a day that publiclyLinked does not count, up to 5000, for the
 *     compliance counts (services/share-provenance.ts sharePublicInScope).
 *   v1.5.1 — 2026-10-09 — The legal-page clause of publiclyLinked is an uncorrelated IN, evaluated once
 *     per statement. The correlated EXISTS scanned every App manifest once per id: 800 ids against
 *     2000 App rows took 3.2 s locally, and the claims workspace read 9 s on aimeat.io.
 *   v1.4.0 — 2026-10-08 — publiclyLinked covers a public stored file ("StorageFile"."aiProvenanceId",
 *     migrations/0096_storage_file_provenance.sql).
 *   v1.4.0 — 2026-10-08 — publiclyLinked covers an app's legal pages: a record named in
 *     manifest.legal.<kind>.aiProvenanceId is public while the app is not operator-hidden, because the
 *     page is served to anyone then. The pages sent a Link to a record that answered 404 (aiprov D3).
 *   v1.5.0 — 2026-10-08 — workspaceProvenanceLinks(): published workspace records carrying a record,
 *     the candidates routes/organisms/share-provenance.ts checks against the share link (aiprov E1). A
 *     separate method, not a clause in publiclyLinked: the share decision is not expressible here.
 *     No migration.
 *   v1.4.0 — 2026-10-08 — Facets group by the minted reason and the record's medium too; the list
 *     filter `unreviewedPublicOnly` no longer reads the stored `required`, because the report
 *     decides each label for the content as it is now. Mirrors the SQLite provider.
 *   v1.3.0 — 2026-08-01 — TARGET-058 Phase 8. aiProvenanceFacets() + listAiProvenance(): the read
 *     side for the operator report, the unlabelled-content sweep and the per-owner view. No
 *     migration — both read existing columns and the jsonb document.
 *   v1.2.0 — 2026-08-01 — TARGET-058 Phase 4 step 0b. getAiProvenanceMany(): one query for a page of
 *     items instead of one per item. No migration — it reads the primary key.
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 2. Visibility follows the content: the stored flag is
 *     gone and the public test is an EXISTS over the items that point at the record.
 *     Schema: migrations/0018_ai_provenance_visibility.sql.
 *   v1.0.0 — 2026-08-01 — TARGET-058 Phase 1. Schema: migrations/0017_ai_provenance.sql.
 */
import { sql, type Selectable } from 'kysely';
import type {
  AiProvenanceRecordRow, AiProvenanceHashQuery,
  AiProvenanceFacet, AiProvenanceFacetQuery, AiProvenanceListQuery, AiProvenanceFacts, AiProvenanceActivity,
} from '../../../interface.js';
import { HASH_RECORDS_PER_ACCOUNT, HASH_LINKS_PER_ACCOUNT, type AiProvenanceHashRow } from '../../../types/ai-provenance.js';
import type { AiProvenance as AiProvenanceDoc } from '../../../../models/ai-provenance-schemas.js';
import type { AiProvenancePick, WorkspaceProvenanceLink } from '../../../repositories/ai-provenance.repository.js';
import { pseudonymiseProvenanceOwnerDb } from './owner-cascade.js';
import type { AiProvenance as AiProvenanceRow, Json } from '../db-types.js';
import type { AccountHold } from '../../../account-hold.js';
import { writeHeld } from './account-hold.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb } from '../helpers.js';
import { likePrefix, likeShape } from '../../../key-prefix.js';
import { withheldLinks } from '../../../withheld-links.js';

/** The most key prefixes one scan names (workspaceProvenanceLinks); the caller asks in groups. */
const SCAN_PREFIXES = 200;

function toRecord(r: Selectable<AiProvenanceRow>): AiProvenanceRecordRow {
  return {
    id: r.id,
    ownerGhii: r.ownerGhii,
    principal: r.principal,
    contentHash: r.contentHash ?? null,
    generatedAt: r.generatedAt,
    createdAt: r.createdAt,
    record: r.record as AiProvenanceDoc,
  };
}

/**
 * A picture of an app that is not everybody's, by the app's newest version: both pictures of an app the operator
 * hid or only its owner opens, and the screenshot of one that opens for signed-in accounts or for one organism
 * while its owner does not show it to everybody (services/stored-files/withheld-file.ts visibilityNow).
 */
const LIMITED_APP_PICTURE = sql`(sf."key" LIKE 'apps/icons/%' OR sf."key" LIKE 'apps/screenshots/%')
             AND COALESCE((SELECT oa."operatorHidden" OR COALESCE(oa."access", '') = 'owner'
                    OR (sf."key" LIKE 'apps/screenshots/%' AND (COALESCE(oa."access", '') = 'signed-in' OR COALESCE(oa."access", '') LIKE 'organism:%')
                        AND COALESCE(oa."manifest"->>'screenshotPublic', '') <> 'true')
                  FROM "App" oa WHERE oa."ownerName" = split_part(regexp_replace(sf."ownerGaii", '^.*#', ''), '@', 1)
                  AND oa."filename" = regexp_replace(sf."key", '^apps/(icons|screenshots)/', '')
                  ORDER BY oa."versionNumber" DESC LIMIT 1), false)`;

/**
 * "Is this record's subject readable by an anonymous visitor right now?" — as a SQL fragment, so the
 * answer is computed against live rows rather than a flag someone has to remember to flip.
 *
 * A public memory record covers memory, workspace records, agent faces and WebMCP tool manifests
 * (all memory-backed). An app counts when it is actually served to anyone who asks: not parked, not
 * operator-hidden, and not behind an access code. A board post counts when its BOARD is public —
 * the visibility lives one table up, which is why this clause is the only one that joins. A stored
 * file counts when it is public: GET /v1/pub serves it to anyone, and its delete is physical. An app's icon and
 * screenshot are stored as public and served by the app's own settings, so one that is not everybody's counts
 * for none.
 *
 * An item this node withholds (withheld-links.ts) counts for none of these; `off` adds nothing to the
 * statement on a node that hides nobody.
 */
const publiclyLinked = (idColumn: string) => {
  const off = withheldLinks();
  const out = (column: string, list: string[]) => (list.length ? sql` AND ${sql.raw(column)} <> ALL(${list}::text[])` : sql``);
  const outUnder = (column: string, starts: string[]) => (starts.length
    ? sql` AND NOT EXISTS (SELECT 1 FROM unnest(${starts}::text[]) AS w("start") WHERE starts_with(${sql.raw(column)}, w."start"))` : sql``);
  const ofOpen = (column: string) => out(`regexp_replace(${column}, '^.*#', '')`, off.accounts);
  const openApp = sql`${out('a."ownerName"', off.owners)}${out(`(a."ownerName" || '/' || a."filename")`, off.apps)}`;
  return sql<boolean>`((
  EXISTS (SELECT 1 FROM "Memory" m WHERE m."aiProvenanceId" = ${sql.raw(idColumn)} AND m."visibility" = 'public'
          AND m."deletedAt" IS NULL${ofOpen('m."ownerGaii"')}${out(`(m."ownerGaii" || '::' || m."key")`, off.memory)}${outUnder(`(m."ownerGaii" || '::' || m."key")`, off.memoryUnder)}${outUnder('m."key"', off.keysUnder)})
  OR EXISTS (SELECT 1 FROM "App" a WHERE a."aiProvenanceId" = ${sql.raw(idColumn)}
             AND a."parked" = false AND a."operatorHidden" = false AND a."accessCode" IS NULL
             AND a."access" IS DISTINCT FROM 'owner'${openApp})
  /* app legal pages (aiprov D3): manifest.legal.<kind>.aiProvenanceId, public while the app is not
     operator-hidden and not its owner's only; served without the access code and while parked (pre-contract information).
     UNCORRELATED on purpose, and an ARRAY(): the subquery does not name the outer id, so it is an
     InitPlan that runs once per statement and its cost is counted once. Correlated, it walked every
     App row (one per version) and its manifest once per id, and a workspace read of 771 records
     took 9 s on aimeat.io (2026-10-09). As IN (SELECT ...) it ran once too, but jsonb_each's
     100-rows-per-app estimate pushed the plan past jit_above_cost and JIT compilation took 190 ms of
     a 220 ms statement. */
  OR ${sql.raw(idColumn)} = ANY(ARRAY(SELECT lg.value->>'aiProvenanceId'
             FROM "App" a, jsonb_each(CASE WHEN jsonb_typeof(a."manifest"->'legal') = 'object'
                                           THEN a."manifest"->'legal' ELSE '{}'::jsonb END) lg
             WHERE a."operatorHidden" = false AND a."access" IS DISTINCT FROM 'owner' AND lg.value->>'aiProvenanceId' IS NOT NULL${openApp}))
  /* end app legal pages */
  OR EXISTS (SELECT 1 FROM "BoardPost" bp JOIN "Board" b ON b."boardId" = bp."boardId"
             WHERE bp."aiProvenanceId" = ${sql.raw(idColumn)} AND b."visibility" = 'public'${ofOpen('bp."authorGaii"')}${ofOpen('b."ownerGaii"')}${out('bp."postId"', off.posts)})
  OR EXISTS (SELECT 1 FROM "StorageFile" sf WHERE sf."aiProvenanceId" = ${sql.raw(idColumn)}
             AND sf."visibility" = 'public'${ofOpen('sf."ownerGaii"')}${out(`(regexp_replace(sf."ownerGaii", '^.*#', '') || '::' || sf."key")`, off.files)}${out(`(sf."ownerGaii" || '::' || sf."key")`, off.fileIds)}${outUnder(`(sf."ownerGaii" || '::' || sf."key")`, off.filesUnder)}
             AND NOT (${LIMITED_APP_PICTURE}))
)${out(idColumn, off.records)})`;
};

/**
 * The figures an agent keeps of its own runs (agents.<name>.statistics.*): readable by anyone, and
 * not content the agent publishes, so aiProvenanceActivity does not count them as public.
 */
const RUN_STATISTICS = sql`EXISTS (SELECT 1 FROM "Memory" rs WHERE rs."aiProvenanceId" = p."id"
          AND rs."key" LIKE 'agents.%.statistics.%')`;

/** Bind-parameter budget for one `IN (...)` statement. Well under the Postgres 65535 ceiling. */
const ID_CHUNK = 1_000;

// The three document fields the report and the sweep group by, read out of the jsonb in SQL. Named
// constants so the facet query and the list query cannot drift on what "unlabelled" means — a sweep
// that counts one population while the report shows another is the kind of disagreement nobody
// notices until a regulator asks. Mirrors the SQLite provider's json_extract() trio.
const HUMAN_INVOLVEMENT = sql<string | null>`p."record"->>'humanInvolvement'`;
const LEVEL = sql<string | null>`p."record"->>'level'`;
/** COALESCE, because an ABSENT disclosure block means no label was computed as required. */
const DISCLOSURE_REQUIRED = sql<boolean>`COALESCE((p."record"->'disclosure'->>'required')::boolean, false)`;
const REASON = sql<string | null>`p."record"->'disclosure'->>'reason'`;
const MEDIA_KIND = sql<string | null>`p."record"->>'mediaKind'`;
const PIPELINE = sql<string | null>`p."record"->'generator'->>'pipeline'`;
const MODEL = sql<string | null>`p."record"->'generator'->>'model'`;
/** A person was recorded reviewing the substance; an absent involvement is not a review. */
const REVIEWED = sql<boolean>`COALESCE(p."record"->>'humanInvolvement' IN ('editorial-control', 'full-human'), false)`;

/**
 * The columns the hash lookup ranks by (AiProvenanceRepository.findAiProvenanceByHash). `generatedAt`
 * and the statement's own words are the declarer's; what this node observed and when it stored the row
 * are not. The SQLite twin has the same names. "C" collation: SQLite compares text by its bytes.
 */
const OBSERVED = sql`COALESCE(p."record"->'attestation'->>'stampedBy' = 'node' AND p."record"->'attestation'->>'observed' = 'true', false)`;
const HASH_RANK = sql`${OBSERVED} AS "obs",
  ROW_NUMBER() OVER (PARTITION BY p."ownerGhii", ${OBSERVED} ORDER BY p."createdAt" DESC, p."id" COLLATE "C" DESC) AS "nth",
  MIN(p."createdAt") OVER (PARTITION BY p."ownerGhii") AS "firstAt"`;
const HASH_ORDER = sql`r."firstAt", r."ownerGhii" COLLATE "C", r."createdAt" DESC, r."id" COLLATE "C" DESC`;

export const aiProvenanceMethods = {
  async createAiProvenance(this: PostgresKyselyStorage, statement: AiProvenanceRecordRow, hold?: AccountHold<AiProvenanceRecordRow>): Promise<void> {
    await writeHeld(this, statement, hold, row => this.db.insertInto('AiProvenance').values({
      id: row.id,
      ownerGhii: row.ownerGhii,
      principal: row.principal,
      contentHash: row.contentHash,
      generatedAt: row.generatedAt,
      createdAt: row.createdAt,
      // jsonb() yields a `<json>::jsonb` SQL fragment; kysely-codegen types the column as the
      // VALUE it reads back, so the fragment needs one narrowing cast on the way in.
      record: jsonb(row.record) as unknown as Json,
    }).execute());
  },

  async pseudonymiseAiProvenance(
    this: PostgresKyselyStorage, name: string, ghiis: string[], pseudonym: string, pick: AiProvenancePick,
  ): Promise<number> {
    return pseudonymiseProvenanceOwnerDb(this.db, name, ghiis, pseudonym, pick);
  },

  async getAiProvenance(this: PostgresKyselyStorage, id: string): Promise<AiProvenanceRecordRow | undefined> {
    const r = await this.db.selectFrom('AiProvenance').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toRecord(r) : undefined;
  },

  async getAiProvenanceMany(this: PostgresKyselyStorage, ids: string[]): Promise<AiProvenanceRecordRow[]> {
    if (ids.length === 0) return [];
    // Distinct ids only: a page where one crew run stamped fifty records carries fifty references to
    // a handful of statements, and binding the duplicates would widen the IN list for nothing.
    const unique = [...new Set(ids)];
    const out: AiProvenanceRecordRow[] = [];
    // Chunked because Postgres caps bind parameters per statement (65535) and the caller's page size
    // is not ours to bound — a workspace can legitimately hold thousands.
    for (let i = 0; i < unique.length; i += ID_CHUNK) {
      const rows = await this.db.selectFrom('AiProvenance').selectAll()
        .where('id', 'in', unique.slice(i, i + ID_CHUNK))
        .execute();
      for (const r of rows) out.push(toRecord(r));
    }
    return out;
  },

  async findAiProvenanceByHash(
    this: PostgresKyselyStorage, contentHash: string, query?: AiProvenanceHashQuery,
  ): Promise<{ items: AiProvenanceHashRow[]; total: number }> {
    const limit = Math.min(Math.max(query?.limit ?? 20, 1), 100);
    // No account has the empty name, so '' stands for a caller with no own records.
    const owner = query?.ownerGhii ?? '';
    const { rows } = await sql<Selectable<AiProvenanceRow> & { firstAt: string; total: string }>`
      SELECT r.* FROM (
        SELECT p.*, COUNT(*) OVER () AS "total", ${HASH_RANK} FROM "AiProvenance" p
         WHERE p."contentHash" = ${contentHash} AND (${publiclyLinked('p."id"')} OR p."ownerGhii" = ${owner})) r
       WHERE r."nth" <= ${HASH_RECORDS_PER_ACCOUNT} OR r."ownerGhii" = ${owner}
       ORDER BY r."obs" DESC, CASE WHEN r."ownerGhii" = ${owner} THEN 0 ELSE 1 END, ${HASH_ORDER}
       LIMIT ${limit}`.execute(this.db);
    return { items: rows.map((r) => ({ ...toRecord(r), accountFirstAt: r.firstAt })), total: rows.length ? Number(rows[0].total) : 0 };
  },

  async publiclyLinkedProvenanceIds(this: PostgresKyselyStorage, ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.selectFrom('AiProvenance').select('id')
      .where('id', 'in', ids)
      .where(publiclyLinked('"AiProvenance"."id"'), '=', true)
      .execute();
    return rows.map((r) => r.id);
  },

  async aiProvenanceFacets(
    this: PostgresKyselyStorage, query?: AiProvenanceFacetQuery,
  ): Promise<AiProvenanceFacet[]> {
    // The statement is built inside withoutJit, where `this.db` is the transaction that turned JIT
    // off (see withoutJit).
    const rows = await withoutJit(this, () => {
      let q = this.db.selectFrom('AiProvenance as p')
        .select([
          HUMAN_INVOLVEMENT.as('hi'),
          LEVEL.as('lvl'),
          sql<string>`substr(p."generatedAt", 1, 10)`.as('day'),
          publiclyLinked('p."id"').as('pub'),
          DISCLOSURE_REQUIRED.as('req'),
          REASON.as('rsn'),
          MEDIA_KIND.as('mk'),
          sql<string>`COUNT(*)`.as('n'),
        ])
        .groupBy(['hi', 'lvl', 'day', 'pub', 'req', 'rsn', 'mk']);
      if (query?.ownerGhii) q = q.where('p.ownerGhii', '=', query.ownerGhii);
      if (query?.since) q = q.where('p.generatedAt', '>=', query.since);
      return q.execute();
    });
    return rows.map((r) => ({
      // `unstated` rather than null: a record whose document somehow lacks the field says nothing
      // about human involvement, and "nothing" must never be counted as "a human was involved".
      humanInvolvement: r.hi ?? 'unstated',
      level: r.lvl ?? 'unstated',
      day: r.day,
      publiclyLinked: r.pub === true,
      disclosureRequired: r.req === true,
      reason: r.rsn ?? null,
      mediaKind: r.mk ?? null,
      // COUNT() comes back as a bigint string on this driver; Number() is exact well past any
      // plausible record count.
      count: Number(r.n),
    }));
  },

  async aiProvenanceActivity(
    this: PostgresKyselyStorage, query?: AiProvenanceFacetQuery,
  ): Promise<AiProvenanceActivity[]> {
    // The public test over a whole population, as the facets: JIT off, the statement built inside
    // withoutJit so that it runs on that transaction.
    const rows = await withoutJit(this, () => {
      let q = this.db.selectFrom('AiProvenance as p')
        .select([
          'p.principal as who',
          PIPELINE.as('pipe'),
          MODEL.as('mdl'),
          sql<boolean>`(${publiclyLinked('p."id"')} AND NOT ${RUN_STATISTICS})`.as('pub'),
          REVIEWED.as('rev'),
          sql<string>`COUNT(*)`.as('n'),
        ])
        .groupBy(['who', 'pipe', 'mdl', 'pub', 'rev']);
      if (query?.ownerGhii) q = q.where('p.ownerGhii', '=', query.ownerGhii);
      if (query?.since) q = q.where('p.generatedAt', '>=', query.since);
      return q.execute();
    });
    return rows.map((r) => ({
      principal: r.who, pipeline: r.pipe ?? null, model: r.mdl ?? null,
      publiclyLinked: r.pub === true, reviewed: r.rev === true, count: Number(r.n),
    }));
  },

  async listAiProvenance(
    this: PostgresKyselyStorage, query?: AiProvenanceListQuery,
  ): Promise<{ items: AiProvenanceRecordRow[]; total: number }> {
    // One WHERE, built once and used by both the count and the page — so a total can never describe
    // a different population from the rows shown under it.
    const conditions = sql<boolean>`${sql.join([
      sql`TRUE`,
      ...(query?.ownerGhii ? [sql`p."ownerGhii" = ${query.ownerGhii}`] : []),
      ...(query?.since ? [sql`p."generatedAt" >= ${query.since}`] : []),
      ...(query?.unreviewedPublicOnly ? [
        publiclyLinked('p."id"'),
        sql`${HUMAN_INVOLVEMENT} IN ('none', 'light-review')`,
      ] : query?.publicOnly ? [publiclyLinked('p."id"')] : []),
      ...(query?.facts ? [factsMatch(query.facts)] : []),
    ], sql` AND `)}`;

    const limit = Math.min(Math.max(query?.limit ?? 50, 1), 500);
    const read = async (): Promise<{ items: AiProvenanceRecordRow[]; total: number }> => {
      const counted = query?.noTotal ? undefined : await this.db.selectFrom('AiProvenance as p')
        .select(sql<string>`COUNT(*)`.as('n'))
        .where(conditions)
        .executeTakeFirst();
      const before = query?.before;
      let q = this.db.selectFrom('AiProvenance as p').selectAll()
        .where(conditions)
        .orderBy('p.generatedAt', 'desc')
        .orderBy('p.id', 'desc')
        .limit(limit);
      // The keyset: the row tuple after the cursor in this order, so no earlier row is read again.
      if (before) q = q.where(sql<boolean>`(p."generatedAt", p."id") < (${before.generatedAt}, ${before.id})`);
      else q = q.offset(Math.max(query?.offset ?? 0, 0));
      const rows = await q.execute();
      return { items: rows.map(toRecord), total: query?.noTotal ? -1 : Number(counted?.n ?? 0) };
    };
    // Only the public test makes these statements whole-population ones (withoutJit).
    return query?.unreviewedPublicOnly || query?.publicOnly ? withoutJit(this, read) : read();
  },

  // ── Workspace share candidates (aiprov E1) — kept apart from publiclyLinked above on purpose:
  //    whether a share link opens one of these is decided in services/workspace/shared-provenance.ts. ──
  async workspaceProvenanceLinks(
    this: PostgresKyselyStorage,
    query: { ids?: string[]; contentHash?: string; limit?: number; scan?: { ownerGhii?: string; since?: string; keyPrefixes?: string[] } },
  ): Promise<WorkspaceProvenanceLink[]> {
    const ids = [...new Set(query.ids ?? [])].slice(0, ID_CHUNK);
    const scan = query.scan;
    if (ids.length === 0 && !query.contentHash && !scan) return [];
    const prefixes = scan?.keyPrefixes?.slice(0, SCAN_PREFIXES);
    if (prefixes && prefixes.length === 0) return [];
    const limit = Math.min(Math.max(query.limit ?? 200, 1), scan ? 5000 : 1000);
    // A scan is a report's population that the SQL rule does not count public; ids and a hash match either.
    const match = scan
      ? sql<boolean>`(${sql.join([
        sql`NOT (${publiclyLinked('p."id"')})`,
        ...(scan.ownerGhii ? [sql`p."ownerGhii" = ${scan.ownerGhii}`] : []),
        ...(scan.since ? [sql`p."generatedAt" >= ${scan.since}`] : []),
        ...(prefixes ? [sql`(${sql.join(prefixes.map(p => sql`m."key" LIKE ${likePrefix(p)}`), sql` OR `)})`] : []),
      ], sql` AND `)})`
      : sql<boolean>`(${sql.join([
        ...(ids.length ? [sql`p."id" IN (${sql.join(ids)})`] : []),
        ...(query.contentHash ? [sql`p."contentHash" = ${query.contentHash}`] : []),
      ], sql` OR `)})`;
    const from = sql`FROM "AiProvenance" p JOIN "Memory" m ON m."aiProvenanceId" = p."id"
       WHERE ${match} AND m."deletedAt" IS NULL AND m."archived" = false
         AND m."key" LIKE 'organism.%.w.%.latest'`;
    // The candidates of a hash are ranked as the lookup ranks its records, so one account's cannot
    // take every place. The ids and a report's scan are the caller's own choice of records.
    if (query.contentHash && !ids.length && !scan) {
      return (await sql<WorkspaceProvenanceLink>`
        SELECT r."id" AS "provenanceId", r."holder" AS "ownerGaii", r."memKey" AS "key", r."firstAt" AS "accountFirstAt" FROM (
          SELECT p."id", p."ownerGhii", p."createdAt", m."ownerGaii" AS "holder", m."key" AS "memKey", ${HASH_RANK} ${from}) r
         WHERE r."nth" <= ${HASH_LINKS_PER_ACCOUNT} ORDER BY r."obs" DESC, ${HASH_ORDER}, r."memKey" COLLATE "C"
         LIMIT ${limit}`.execute(this.db)).rows;
    }
    const read = () => sql<WorkspaceProvenanceLink>`
      SELECT p."id" AS "provenanceId", m."ownerGaii" AS "ownerGaii", m."key" AS "key"
        ${from} ${scan ? sql`` : sql`ORDER BY p."id", m."key"`}
       LIMIT ${limit}`.execute(this.db);
    // A scan evaluates the public test over a report's whole population; ids and a hash read a few rows.
    const rows = await (scan ? withoutJit(this, read) : read());
    return rows.rows;
  },

  // ── Served page candidates, kept apart from publiclyLinked for the same reason: whether the page is
  //    served now is decided in services/page-provenance/served-page.ts. ──
  async fileProvenanceIds(
    this: PostgresKyselyStorage,
    query: { keys: Array<{ prefix: string; suffix: string }>; contentHash?: string; limit?: number; scan?: { ownerGhii?: string; since?: string } },
  ): Promise<string[]> {
    if (query.keys.length === 0) return [];
    const limit = Math.min(Math.max(query.limit ?? 200, 1), 5000);
    const match = sql<boolean>`(${sql.join([
      ...(query.contentHash ? [sql`p."contentHash" = ${query.contentHash}`] : []),
      ...(query.scan?.ownerGhii ? [sql`p."ownerGhii" = ${query.scan.ownerGhii}`] : []),
      ...(query.scan?.since ? [sql`p."generatedAt" >= ${query.scan.since}`] : []),
      sql`(${sql.join(query.keys.map(k => sql`sf."key" LIKE ${likeShape(k.prefix, k.suffix)}`), sql` OR `)})`,
    ], sql` AND `)})`;
    const read = () => sql<{ id: string }>`
      SELECT DISTINCT p."id", p."createdAt"
        FROM "AiProvenance" p JOIN "StorageFile" sf ON sf."aiProvenanceId" = p."id"
       WHERE ${match} AND sf."visibility" <> 'public' AND NOT (${publiclyLinked('p."id"')})
       ORDER BY p."createdAt" DESC, p."id" DESC LIMIT ${limit}`.execute(this.db);
    const { rows } = await (query.scan ? withoutJit(this, read) : read());
    return rows.map((r) => r.id);
  },
};

/**
 * Run a statement that reads a report's whole population with JIT compilation off.
 *
 * The public test puts these plans far past `jit_above_cost` (6.4 million against 100 000 for the
 * facet query on a node with 231 000 records), and the planner then compiles the expressions of a
 * statement that runs once. Measured on such a node on 2026-11-26: JIT took 2.2 s of a 2.4 s facet
 * query and about half of each list and scan statement; with `jit = off` the facet query took 1.0 s.
 * `SET LOCAL` lasts to the end of the transaction, so the setting never reaches another statement
 * of the pool; inside a caller's transaction it stays off for the rest of that transaction.
 *
 * `run` must build its statement from `storage.db` when it is called, never before: `db` names the
 * open transaction only inside this callback. A statement built outside ran on a second pooled
 * connection with JIT on while the transaction held the first, so 20 calls at once held every
 * connection of the pool and each waited for a second one until all failed (secaudit2026nov26).
 */
function withoutJit<T>(storage: PostgresKyselyStorage, run: () => Promise<T>): Promise<T> {
  return storage.transaction(async () => {
    await sql`SET LOCAL jit = off`.execute(storage.db);
    return run();
  });
}

/**
 * The rows whose four facts equal one of the named combinations (AiProvenanceListQuery.facts). A
 * facet names an absent involvement or level `unstated`, so that word matches the absent field.
 */
function factsMatch(facts: AiProvenanceFacts[]) {
  if (facts.length === 0) return sql<boolean>`FALSE`;
  const absent = (v: string | null): string | null => (v === 'unstated' ? null : v);
  return sql<boolean>`(${sql.join(facts.map(f => sql`(
    ${HUMAN_INVOLVEMENT} IS NOT DISTINCT FROM ${absent(f.humanInvolvement)}::text
    AND ${LEVEL} IS NOT DISTINCT FROM ${absent(f.level)}::text
    AND ${MEDIA_KIND} IS NOT DISTINCT FROM ${f.mediaKind}::text
    AND ${REASON} IS NOT DISTINCT FROM ${f.reason}::text)`), sql` OR `)})`;
}
