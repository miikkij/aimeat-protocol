/**
 * @file src/storage/providers/sqlite/methods/ai-provenance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite implementation of the addressable AI provenance store (TARGET-058). Four
 *   methods, no update and no delete: a provenance record is an attributable statement about a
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
 * @usage merged onto SqliteStorage.prototype in ../index.ts
 * @version-history
 *   2026-12-28 — The icon or the screenshot of an app does not make its record public while the app's settings
 *     keep it from everybody (security review portion 87).
 *   2026-12-28 — The same for a decided file, and for the parts of a decided skill, knowledge package, data
 *     package or organism (security review portion 85, H-6).
 *   2026-12-27 — An item of a closed account, or one a moderator decided against, does not make its record
 *     public; PUBLICLY_LINKED is the function publiclyLinked() now (consumer accounts phase 5).
 *   2026-12-26 — The record of an app only its owner opens, and of its legal pages, is not public by that app.
 *   v1.17.0 — 2026-12-24 — createAiProvenance takes an account hold (account-hold.ts; security review, item 51.4a).
 *   v1.16.0 — 2026-12-24 — One hash lookup from the two of security review portions 38 and 51: the order and the
 *     limit per account of portion 51, with `{ items, total }` of portion 38.
 *   v1.15.0 — 2026-12-24 — pseudonymiseAiProvenance, for records stored beside an account erasure.
 *     Mirrors the Postgres provider (security review portion 51, change-prover).
 *   v1.14.0 — 2026-12-23 — The hash lookup and the share candidates of a hash answer when each account's
 *     first record was stored (security review portion 51, change-prover). Mirrors the Postgres provider.
 *   v1.13.0 — 2026-12-23 — The hash lookup and the share candidates of a hash are ordered by what this
 *     node observed and stored, with a limit per account; countAiProvenanceByHash (security review
 *     portion 51, F-e2e0461187). Mirrors the Postgres provider.
 *   v1.12.0 — 2026-12-23 — findAiProvenanceByHash orders by what the node observed and by its own creation
 *     time, gives each account a share of the page, and answers the total. fileProvenanceIds(): the
 *     candidates for the record of a served page. Mirrors the Postgres provider (security review
 *     portion 38, F-74c14f4119).
 *   v1.12.0 — 2026-12-23 — aiProvenanceActivity counts an agent's own run statistics as not public
 *     (RUN_STATISTICS). Mirrors the Postgres provider.
 *   v1.11.0 — 2026-11-26 — listAiProvenance({ before }): a keyset page, ordered by generatedAt and then
 *     id, for a reader that walks every record (the owner export). Mirrors the Postgres provider.
 *   v1.10.0 — 2026-11-26 — aiProvenanceActivity(): counts by principal, pipeline, model, public and
 *     reviewed. Mirrors the Postgres provider.
 *   v1.9.0 — 2026-11-26 — workspaceProvenanceLinks({ scan: { keyPrefixes } }): a scan of the named
 *     workspaces only. Mirrors the Postgres provider.
 *   v1.8.0 — 2026-11-26 — listAiProvenance({ facts, noTotal }): the rows of named fact combinations,
 *     and a read without the count statement.
 *   v1.7.0 — 2026-10-28 — listAiProvenance({ publicOnly }): public records, reviewed or not.
 *   v1.6.0 — 2026-10-16 — workspaceProvenanceLinks({ scan }): every workspace share candidate of one
 *     owner or the node since a day that PUBLICLY_LINKED does not count, up to 5000. Mirrors the
 *     Postgres provider.
 *   v1.5.1 — 2026-10-09 — The legal-page clause of PUBLICLY_LINKED is an uncorrelated IN, evaluated
 *     once per statement instead of once per id. Mirrors the Postgres provider.
 *   v1.4.0 — 2026-10-08 — PUBLICLY_LINKED covers a public stored file (storage_files.aiProvenanceId):
 *     a speech clip or picture made public in place answered 404 at its own record.
 *   v1.4.0 — 2026-10-08 — PUBLICLY_LINKED covers an app's legal pages: a record named in
 *     manifest.legal.<kind>.aiProvenanceId is public while the app is not operator-hidden, because the
 *     page is served to anyone then. The pages sent a Link to a record that answered 404 (aiprov D3).
 *   v1.5.0 — 2026-10-08 — workspaceProvenanceLinks(): published workspace records carrying a record,
 *     the candidates routes/organisms/share-provenance.ts checks against the share link (aiprov E1). A
 *     separate method, not a clause in PUBLICLY_LINKED: the share decision is not expressible here.
 *   v1.4.0 — 2026-10-08 — Facets group by the minted reason and the record's medium too; the list
 *     filter `unreviewedPublicOnly` no longer reads the stored `required`, because the report
 *     decides each label for the content as it is now.
 *   v1.3.0 — 2026-08-01 — TARGET-058 Phase 8. aiProvenanceFacets() + listAiProvenance(): the read
 *     side for the operator report, the unlabelled-content sweep and the per-owner view. Grouped in
 *     SQL over the whole table — a capped page would make "how many public items carry no label" a
 *     number that quietly means something else.
 *   v1.2.0 — 2026-08-01 — TARGET-058 Phase 4 step 0b. getAiProvenanceMany(): one query for a page of
 *     items instead of one per item. The N+1 it replaces grew with the CONTENT rather than with the
 *     traffic, and Phase 4's MCP read tools hit the same path.
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 2. Visibility follows the content: the stored flag is
 *     gone and the public test is an EXISTS over the items that point at the record.
 *   v1.0.0 — 2026-08-01 — TARGET-058 Phase 1.
 */
import type {
  AiProvenanceRecordRow, AiProvenanceHashQuery,
  AiProvenanceFacet, AiProvenanceFacetQuery, AiProvenanceListQuery, AiProvenanceActivity,
} from '../../../interface.js';
import { HASH_RECORDS_PER_ACCOUNT, HASH_LINKS_PER_ACCOUNT, type AiProvenanceHashRow } from '../../../types/ai-provenance.js';
import type { AiProvenance } from '../../../../models/ai-provenance-schemas.js';
import type { AiProvenancePick, WorkspaceProvenanceLink } from '../../../repositories/ai-provenance.repository.js';
import { pseudonymiseProvenanceOwner } from '../repos/ai-provenance-erasure.js';
import type { AccountHold } from '../../../account-hold.js';
import { writeHeld } from './account-hold.js';
import type { SqliteStorage } from '../index.js';
import { globPrefix, globShape } from '../../../key-prefix.js';
import { withheldLinks } from '../../../withheld-links.js';

/** The most key prefixes one scan names (workspaceProvenanceLinks); the caller asks in groups. */
const SCAN_PREFIXES = 200;

function deserialize(row: Record<string, unknown>): AiProvenanceRecordRow {
  return {
    id: row.id as string,
    ownerGhii: row.ownerGhii as string,
    principal: row.principal as string,
    contentHash: (row.contentHash as string | null) ?? null,
    generatedAt: row.generatedAt as string,
    createdAt: row.createdAt as string,
    record: JSON.parse(row.record as string) as AiProvenance,
  };
}

/**
 * "Is this record's subject readable by an anonymous visitor right now?" — as SQL, so the answer is
 * computed against live rows rather than a flag someone has to remember to flip.
 *
 * A public memory record covers memory, workspace records, agent faces and WebMCP tool manifests
 * (all memory-backed). An app counts when it is actually served to anyone who asks: not parked, not
 * operator-hidden, not behind an access code and not opened by its owner only. A board post counts when its BOARD is public —
 * the visibility lives one table up, which is why this clause is the only one that joins.
 *
 * A DELETED memory record is not readable by anyone, so it cannot keep a provenance record public.
 * The clause said `visibility = 'public'` and nothing else until 2026-09-04, so deleting the public
 * thing left its provenance answering "yes, somebody can read this" about a row that had gone.
 *
 * A stored file counts when it is public: GET /v1/pub serves it to anyone. A deleted file has no
 * row at all (the delete is physical), so it needs no `deletedAt` test. An app's icon and screenshot are
 * stored as public and served by the app's own settings, so one that is not everybody's counts for none.
 *
 * An item this node withholds (withheld-links.ts) counts for none of these; nothing is added to the
 * statement on a node that hides nobody. Its lists go in as quoted JSON text and not as `?`: the test
 * stands before other parameters in one statement and after them in the next.
 */
const publiclyLinked = (): string => {
  const off = withheldLinks();
  const json = (list: string[]): string => `json_each('${JSON.stringify(list).replaceAll("'", "''")}')`;
  const out = (column: string, list: string[]): string => (list.length ? ` AND ${column} NOT IN (SELECT value FROM ${json(list)})` : '');
  const outUnder = (column: string, starts: string[]): string => (starts.length
    ? ` AND NOT EXISTS (SELECT 1 FROM ${json(starts)} w WHERE substr(${column}, 1, length(w.value)) = w.value)` : '');
  const account = (column: string): string => `substr(${column}, instr(${column}, '#') + 1)`;
  const ofOpen = (column: string): string => out(account(column), off.accounts);
  const openApp = `${out('a.ownerName', off.owners)}${out("(a.ownerName || '/' || a.filename)", off.apps)}`;
  // A picture of an app that is not everybody's, by the app's newest version: both pictures of an app the
  // operator hid or only its owner opens, and the screenshot of one that opens for signed-in accounts or for one
  // organism while its owner does not show it to everybody (services/stored-files/withheld-file.ts visibilityNow).
  const holder = account('sf.ownerGaii');
  const limitedAppPicture = `((sf.key GLOB 'apps/icons/*' OR sf.key GLOB 'apps/screenshots/*')
             AND COALESCE((SELECT oa.operatorHidden = 1 OR COALESCE(oa.access, '') = 'owner'
                    OR (sf.key GLOB 'apps/screenshots/*' AND (COALESCE(oa.access, '') = 'signed-in' OR COALESCE(oa.access, '') GLOB 'organism:*')
                        AND COALESCE(CASE WHEN json_valid(oa.manifest) THEN json_extract(oa.manifest, '$.screenshotPublic') END, 0) <> 1)
                  FROM apps oa WHERE oa.ownerName = substr(${holder}, 1, instr(${holder} || '@', '@') - 1)
                  AND oa.filename = substr(sf.key, instr(substr(sf.key, 6), '/') + 6) ORDER BY oa.versionNumber DESC LIMIT 1), 0))`;
  return `((
  EXISTS (SELECT 1 FROM memory m WHERE m.aiProvenanceId = p.id AND m.visibility = 'public'
          AND m.deletedAt IS NULL${ofOpen('m.ownerGaii')}${out("(m.ownerGaii || '::' || m.key)", off.memory)}${outUnder("(m.ownerGaii || '::' || m.key)", off.memoryUnder)}${outUnder('m.key', off.keysUnder)})
  OR EXISTS (SELECT 1 FROM apps a WHERE a.aiProvenanceId = p.id
             AND a.parked = 0 AND a.operatorHidden = 0 AND a.accessCode IS NULL AND COALESCE(a.access, '') <> 'owner'${openApp})
  /* app legal pages (aiprov D3): manifest.legal.<kind>.aiProvenanceId, public while the app is not
     operator-hidden and not its owner's only; served without the access code and while parked (pre-contract information).
     UNCORRELATED on purpose: SQLite evaluates the list once per statement and probes it per row.
     Correlated, it searched every app row's manifest once per id (the Postgres twin took 9 s for a
     771-record workspace read on aimeat.io, 2026-10-09). Only an OBJECT entry is read: json_extract
     on a plain-string entry (a restored backup can carry one) throws "malformed JSON" and would fail
     the whole statement, which the old instr() prefilter happened to avoid. */
  OR p.id IN (SELECT CASE WHEN lg.type = 'object' THEN json_extract(lg.value, '$.aiProvenanceId') END
             FROM apps a, json_each(CASE WHEN json_valid(a.manifest) THEN a.manifest ELSE '{}' END, '$.legal') lg
             WHERE a.operatorHidden = 0 AND COALESCE(a.access, '') <> 'owner'
               AND (CASE WHEN lg.type = 'object' THEN json_extract(lg.value, '$.aiProvenanceId') END) IS NOT NULL${openApp})
  /* end app legal pages */
  OR EXISTS (SELECT 1 FROM board_posts bp JOIN boards b ON b.id = bp.boardId
             WHERE bp.aiProvenanceId = p.id AND b.visibility = 'public'${ofOpen('bp.authorGaii')}${ofOpen('b.ownerGaii')}${out('bp.id', off.posts)})
  OR EXISTS (SELECT 1 FROM storage_files sf WHERE sf.aiProvenanceId = p.id AND sf.visibility = 'public'${ofOpen('sf.ownerGaii')}${out(`(${account('sf.ownerGaii')} || '::' || sf.key)`, off.files)}${out("(sf.ownerGaii || '::' || sf.key)", off.fileIds)}${outUnder("(sf.ownerGaii || '::' || sf.key)", off.filesUnder)}
             AND NOT ${limitedAppPicture})
)${out('p.id', off.records)})`;
};
/**
 * The figures an agent keeps of its own runs (agents.<name>.statistics.*): readable by anyone, and
 * not content the agent publishes, so aiProvenanceActivity does not count them as public.
 */
const RUN_STATISTICS = `EXISTS (SELECT 1 FROM memory rs WHERE rs.aiProvenanceId = p.id
          AND rs.key GLOB 'agents.*.statistics.*')`;

/** Bound-parameter budget for one `IN (...)` statement. Well under SQLite's 999-parameter default. */
const ID_CHUNK = 500;

// The three document fields the report and the sweep group by, read out of the JSON in SQL. Named
// constants so the facet query and the list query cannot drift on what "unlabelled" means — a sweep
// that counts one population while the report shows another is the kind of disagreement nobody
// notices until a regulator asks.
const HUMAN_INVOLVEMENT = "json_extract(p.record, '$.humanInvolvement')";
const LEVEL = "json_extract(p.record, '$.level')";
/** SQLite reads a JSON `true` as the integer 1. */
const DISCLOSURE_REQUIRED = "json_extract(p.record, '$.disclosure.required') = 1";
const REASON = "json_extract(p.record, '$.disclosure.reason')";
const MEDIA_KIND = "json_extract(p.record, '$.mediaKind')";
const PIPELINE = "json_extract(p.record, '$.generator.pipeline')";
const MODEL = "json_extract(p.record, '$.generator.model')";

/**
 * The columns the hash lookup ranks by (AiProvenanceRepository.findAiProvenanceByHash). `generatedAt`
 * and the statement's own words are the declarer's; what this node observed and when it stored the row
 * are not. The Postgres twin is hashRank/hashOrder.
 */
const OBSERVED = "COALESCE(json_extract(p.record, '$.attestation.stampedBy') = 'node' AND json_extract(p.record, '$.attestation.observed') = 1, 0)";
const HASH_RANK = `${OBSERVED} AS obs,
  ROW_NUMBER() OVER (PARTITION BY p.ownerGhii, ${OBSERVED} ORDER BY p.createdAt DESC, p.id DESC) AS nth,
  MIN(p.createdAt) OVER (PARTITION BY p.ownerGhii) AS firstAt`;
const HASH_ORDER = 'r.firstAt, r.ownerGhii, r.createdAt DESC, r.id DESC';

export const aiProvenanceMethods = {
  async createAiProvenance(this: SqliteStorage, statement: AiProvenanceRecordRow, hold?: AccountHold<AiProvenanceRecordRow>): Promise<void> {
    await writeHeld(this, statement, hold, row => this.db.prepare(
      `INSERT INTO ai_provenance (id, ownerGhii, principal, contentHash, generatedAt, createdAt, record)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      row.id, row.ownerGhii, row.principal, row.contentHash,
      row.generatedAt, row.createdAt,
      JSON.stringify(row.record),
    ));
  },

  async pseudonymiseAiProvenance(
    this: SqliteStorage, name: string, ghiis: string[], pseudonym: string, pick: AiProvenancePick,
  ): Promise<number> {
    return pseudonymiseProvenanceOwner(this.db, name, ghiis, pseudonym, pick);
  },

  async getAiProvenance(this: SqliteStorage, id: string): Promise<AiProvenanceRecordRow | undefined> {
    const row = this.db.prepare('SELECT * FROM ai_provenance WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? deserialize(row) : undefined;
  },

  async getAiProvenanceMany(this: SqliteStorage, ids: string[]): Promise<AiProvenanceRecordRow[]> {
    if (ids.length === 0) return [];
    // Distinct ids only: a page where one crew run stamped fifty records carries fifty references to
    // a handful of statements, and binding the duplicates would widen the IN list for nothing.
    const unique = [...new Set(ids)];
    const out: AiProvenanceRecordRow[] = [];
    // Chunked because SQLite caps bound parameters per statement (999 on the older default) and the
    // caller's page size is not ours to bound — a workspace can legitimately hold thousands.
    for (let i = 0; i < unique.length; i += ID_CHUNK) {
      const chunk = unique.slice(i, i + ID_CHUNK);
      const rows = this.db.prepare(
        `SELECT * FROM ai_provenance WHERE id IN (${chunk.map(() => '?').join(',')})`
      ).all(...chunk) as Record<string, unknown>[];
      for (const r of rows) out.push(deserialize(r));
    }
    return out;
  },

  async findAiProvenanceByHash(
    this: SqliteStorage, contentHash: string, query?: AiProvenanceHashQuery,
  ): Promise<{ items: AiProvenanceHashRow[]; total: number }> {
    const limit = Math.min(Math.max(query?.limit ?? 20, 1), 100);
    // No account has the empty name, so '' stands for a caller with no own records.
    const owner = query?.ownerGhii ?? '';
    const rows = this.db.prepare(
      `SELECT r.* FROM (
         SELECT p.*, COUNT(*) OVER () AS total, ${HASH_RANK} FROM ai_provenance p
          WHERE p.contentHash = ? AND (${publiclyLinked()} OR p.ownerGhii = ?)) r
        WHERE r.nth <= ? OR r.ownerGhii = ?
        ORDER BY r.obs DESC, CASE WHEN r.ownerGhii = ? THEN 0 ELSE 1 END, ${HASH_ORDER} LIMIT ?`
    ).all(contentHash, owner, HASH_RECORDS_PER_ACCOUNT, owner, owner, limit) as Record<string, unknown>[];
    return { items: rows.map((r) => ({ ...deserialize(r), accountFirstAt: r.firstAt as string })), total: rows.length ? Number(rows[0].total) : 0 };
  },

  async publiclyLinkedProvenanceIds(this: SqliteStorage, ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.db.prepare(
      `SELECT p.id FROM ai_provenance p WHERE p.id IN (${placeholders}) AND ${publiclyLinked()}`
    ).all(...ids) as { id: string }[];
    return rows.map((r) => r.id);
  },

  async aiProvenanceFacets(
    this: SqliteStorage, query?: AiProvenanceFacetQuery,
  ): Promise<AiProvenanceFacet[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query?.ownerGhii) { where.push('p.ownerGhii = ?'); params.push(query.ownerGhii); }
    if (query?.since) { where.push('p.generatedAt >= ?'); params.push(query.since); }
    const rows = this.db.prepare(
      `SELECT ${HUMAN_INVOLVEMENT} AS hi, ${LEVEL} AS lvl, substr(p.generatedAt, 1, 10) AS day,
              CASE WHEN ${publiclyLinked()} THEN 1 ELSE 0 END AS pub,
              CASE WHEN ${DISCLOSURE_REQUIRED} THEN 1 ELSE 0 END AS req,
              ${REASON} AS rsn, ${MEDIA_KIND} AS mk,
              COUNT(*) AS n
         FROM ai_provenance p
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        GROUP BY hi, lvl, day, pub, req, rsn, mk`
    ).all(...params) as Array<{ hi: string | null; lvl: string | null; day: string; pub: number; req: number; rsn: string | null; mk: string | null; n: number }>;
    return rows.map((r) => ({
      // `unstated` rather than null: a record whose document somehow lacks the field says nothing
      // about human involvement, and "nothing" must never be counted as "a human was involved".
      humanInvolvement: r.hi ?? 'unstated',
      level: r.lvl ?? 'unstated',
      day: r.day,
      publiclyLinked: r.pub === 1,
      disclosureRequired: r.req === 1,
      reason: r.rsn ?? null,
      mediaKind: r.mk ?? null,
      count: r.n,
    }));
  },

  async aiProvenanceActivity(
    this: SqliteStorage, query?: AiProvenanceFacetQuery,
  ): Promise<AiProvenanceActivity[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query?.ownerGhii) { where.push('p.ownerGhii = ?'); params.push(query.ownerGhii); }
    if (query?.since) { where.push('p.generatedAt >= ?'); params.push(query.since); }
    const rows = this.db.prepare(
      `SELECT p.principal AS who, ${PIPELINE} AS pipe, ${MODEL} AS mdl,
              CASE WHEN ${publiclyLinked()} AND NOT ${RUN_STATISTICS} THEN 1 ELSE 0 END AS pub,
              CASE WHEN ${HUMAN_INVOLVEMENT} IN ('editorial-control', 'full-human') THEN 1 ELSE 0 END AS rev,
              COUNT(*) AS n
         FROM ai_provenance p
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        GROUP BY who, pipe, mdl, pub, rev`
    ).all(...params) as Array<{ who: string; pipe: string | null; mdl: string | null; pub: number; rev: number; n: number }>;
    return rows.map((r) => ({
      principal: r.who, pipeline: r.pipe ?? null, model: r.mdl ?? null,
      publiclyLinked: r.pub === 1, reviewed: r.rev === 1, count: r.n,
    }));
  },

  async listAiProvenance(
    this: SqliteStorage, query?: AiProvenanceListQuery,
  ): Promise<{ items: AiProvenanceRecordRow[]; total: number }> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query?.ownerGhii) { where.push('p.ownerGhii = ?'); params.push(query.ownerGhii); }
    if (query?.since) { where.push('p.generatedAt >= ?'); params.push(query.since); }
    if (query?.unreviewedPublicOnly) {
      where.push(publiclyLinked());
      where.push(`${HUMAN_INVOLVEMENT} IN ('none', 'light-review')`);
    } else if (query?.publicOnly) {
      where.push(publiclyLinked());
    }
    if (query?.facts) {
      // `IS` is SQLite's null-safe equality. A facet names an absent involvement or level `unstated`.
      const absent = (v: string | null): string | null => (v === 'unstated' ? null : v);
      where.push(query.facts.length === 0 ? '0' : `(${query.facts.map(() =>
        `(${HUMAN_INVOLVEMENT} IS ? AND ${LEVEL} IS ? AND ${MEDIA_KIND} IS ? AND ${REASON} IS ?)`).join(' OR ')})`);
      for (const f of query.facts) params.push(absent(f.humanInvolvement), absent(f.level), f.mediaKind, f.reason);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = query?.noTotal ? -1 : (this.db.prepare(`SELECT COUNT(*) AS n FROM ai_provenance p ${clause}`)
      .get(...params) as { n: number }).n;
    const limit = Math.min(Math.max(query?.limit ?? 50, 1), 500);
    // The keyset (query.before): the rows after the cursor in this order, so no earlier row is read again.
    const before = query?.before;
    const pageWhere = before ? `${clause ? `${clause} AND` : 'WHERE'} (p.generatedAt, p.id) < (?, ?)` : clause;
    const pageParams = before ? [...params, before.generatedAt, before.id] : params;
    const rows = this.db.prepare(
      `SELECT p.* FROM ai_provenance p ${pageWhere} ORDER BY p.generatedAt DESC, p.id DESC LIMIT ? OFFSET ?`
    ).all(...pageParams, limit, before ? 0 : Math.max(query?.offset ?? 0, 0)) as Record<string, unknown>[];
    return { items: rows.map(deserialize), total };
  },

  // ── Workspace share candidates (aiprov E1) — kept apart from PUBLICLY_LINKED above on purpose:
  //    whether a share link opens one of these is decided in services/workspace/shared-provenance.ts. ──
  async workspaceProvenanceLinks(
    this: SqliteStorage,
    query: { ids?: string[]; contentHash?: string; limit?: number; scan?: { ownerGhii?: string; since?: string; keyPrefixes?: string[] } },
  ): Promise<WorkspaceProvenanceLink[]> {
    const ids = [...new Set(query.ids ?? [])].slice(0, ID_CHUNK);
    const scan = query.scan;
    if (ids.length === 0 && !query.contentHash && !scan) return [];
    const prefixes = scan?.keyPrefixes?.slice(0, SCAN_PREFIXES);
    if (prefixes && prefixes.length === 0) return [];
    const limit = Math.min(Math.max(query.limit ?? 200, 1), scan ? 5000 : 1000);
    const match: string[] = [];
    const params: unknown[] = [];
    // A scan is a report's population that the SQL rule does not count public; ids and a hash match either.
    if (scan) {
      match.push(`NOT (${publiclyLinked()})`);
      if (scan.ownerGhii) { match.push('p.ownerGhii = ?'); params.push(scan.ownerGhii); }
      if (scan.since) { match.push('p.generatedAt >= ?'); params.push(scan.since); }
      if (prefixes) { match.push(`(${prefixes.map(() => 'm.key GLOB ?').join(' OR ')})`); params.push(...prefixes.map(globPrefix)); }
    } else {
      if (ids.length) { match.push(`p.id IN (${ids.map(() => '?').join(',')})`); params.push(...ids); }
      if (query.contentHash) { match.push('p.contentHash = ?'); params.push(query.contentHash); }
    }
    const from = `FROM ai_provenance p JOIN memory m ON m.aiProvenanceId = p.id
        WHERE (${match.join(scan ? ' AND ' : ' OR ')}) AND m.deletedAt IS NULL AND m.archived = 0
          AND m.key LIKE 'organism.%.w.%.latest'`;
    // The candidates of a hash are ranked as the lookup ranks its records, so one account's cannot
    // take every place. The ids and a report's scan are the caller's own choice of records.
    if (query.contentHash && !ids.length && !scan) {
      return this.db.prepare(
        `SELECT r.id AS provenanceId, r.holder AS ownerGaii, r.memKey AS key, r.firstAt AS accountFirstAt FROM (
           SELECT p.id, p.ownerGhii, p.createdAt, m.ownerGaii AS holder, m.key AS memKey, ${HASH_RANK} ${from}) r
          WHERE r.nth <= ? ORDER BY r.obs DESC, ${HASH_ORDER}, r.memKey LIMIT ?`
      ).all(...params, HASH_LINKS_PER_ACCOUNT, limit) as WorkspaceProvenanceLink[];
    }
    return this.db.prepare(
      `SELECT p.id AS provenanceId, m.ownerGaii AS ownerGaii, m.key AS key ${from}
        ${scan ? '' : 'ORDER BY p.id, m.key'} LIMIT ?`
    ).all(...params, limit) as WorkspaceProvenanceLink[];
  },

  // ── Served page candidates, kept apart from PUBLICLY_LINKED for the same reason: whether the page is
  //    served now is decided in services/page-provenance/served-page.ts. ──
  async fileProvenanceIds(
    this: SqliteStorage,
    query: { keys: Array<{ prefix: string; suffix: string }>; contentHash?: string; limit?: number; scan?: { ownerGhii?: string; since?: string } },
  ): Promise<string[]> {
    if (query.keys.length === 0) return [];
    const limit = Math.min(Math.max(query.limit ?? 200, 1), 5000);
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.contentHash) { where.push('p.contentHash = ?'); params.push(query.contentHash); }
    if (query.scan?.ownerGhii) { where.push('p.ownerGhii = ?'); params.push(query.scan.ownerGhii); }
    if (query.scan?.since) { where.push('p.generatedAt >= ?'); params.push(query.scan.since); }
    where.push(`(${query.keys.map(() => 'sf.key GLOB ?').join(' OR ')})`);
    params.push(...query.keys.map(k => globShape(k.prefix, k.suffix)));
    const rows = this.db.prepare(
      `SELECT DISTINCT p.id, p.createdAt
         FROM ai_provenance p JOIN storage_files sf ON sf.aiProvenanceId = p.id
        WHERE ${where.join(' AND ')} AND sf.visibility <> 'public' AND NOT (${publiclyLinked()})
        ORDER BY p.createdAt DESC, p.id DESC LIMIT ?`
    ).all(...params, limit) as { id: string }[];
    return rows.map((r) => r.id);
  },
};
