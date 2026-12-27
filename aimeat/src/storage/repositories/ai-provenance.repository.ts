/**
 * @file src/storage/repositories/ai-provenance.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Repository interface for addressable AI provenance records (TARGET-058). Append-only
 *   by design: a provenance record is an attributable statement about a specific set of bytes, so
 *   correcting one means minting a new record about the new bytes, never editing the old statement.
 *   There is deliberately no method here that updates a statement or deletes a record. The one method
 *   that writes a stored row, pseudonymiseAiProvenance, changes whose record it is after the person was
 *   erased, never what the record says.
 * @structure
 *   - createAiProvenance(row)                  -- append one record
 *   - pseudonymiseAiProvenance(…)              -- an erased person out of records stored beside the erasure
 *   - getAiProvenance(id)                      -- resolve by node-local id (route authorizes)
 *   - getAiProvenanceMany(ids)                 -- the batch form, so a page of items costs one query
 *   - findAiProvenanceByHash(hash, query)      -- the DETECTION lookup, filtered in SQL
 *   - publiclyLinkedProvenanceIds(ids)         -- THE visibility rule: which records describe
 *                                                 content that is publicly readable right now
 *   - aiProvenanceFacets(query)                -- SQL-side counts for the operator report + sweep
 *   - listAiProvenance(query)                  -- the records themselves, newest first
 *   - workspaceProvenanceLinks(query)          -- published workspace records carrying a record:
 *                                                 the candidates a share link may open
 *   - fileProvenanceIds(query)                 -- records of owner-only files with a named key shape:
 *                                                 the candidates a served page may open
 * @usage
 *   import type { AiProvenanceRepository } from './repositories/ai-provenance.repository.js';
 * @version-history
 *   v1.12.0 — 2026-12-24 — createAiProvenance takes an account hold (../account-hold.ts; security review, item 51.4a).
 *   v1.11.0 — 2026-12-24 — One hash lookup from the two of security review portions 38 and 51: the order and the
 *     limit per account of portion 51, with `{ items, total }` of portion 38.
 *   v1.10.0 — 2026-12-24 — pseudonymiseAiProvenance, for records stored beside an account erasure. No
 *     migration (security review portion 51, change-prover).
 *   v1.9.0 — 2026-12-23 — findAiProvenanceByHash and the share candidates of a hash answer when each
 *     account's first record was stored. No migration (security review portion 51, change-prover).
 *   v1.8.0 — 2026-12-23 — findAiProvenanceByHash orders by what this node observed and stored, with a
 *     limit per account, and countAiProvenanceByHash says how many there are; the share candidates of a
 *     hash have the same order. No migration (security review portion 51, F-e2e0461187).
 *   v1.8.0 — 2026-12-23 — findAiProvenanceByHash answers `{ items, total }` in an order no declarer decides,
 *     with a share of the page per account (security review portion 38, F-74c14f4119). fileProvenanceIds():
 *     the candidates for a record a served page carries. No migration.
 *   v1.7.0 — 2026-11-26 — aiProvenanceActivity(): counts by principal, pipeline, model, public and
 *     reviewed, for the register draft, which read pages of the newest records. No migration.
 *   v1.6.0 — 2026-11-26 — workspaceProvenanceLinks({ scan: { keyPrefixes } }): a scan of the named
 *     workspaces only, so a report asks about the workspaces whose share is open. No migration.
 *   v1.5.0 — 2026-10-16 — workspaceProvenanceLinks({ scan }): every share candidate in a report's
 *     population that the SQL rule counts private, for the compliance counts. No migration.
 *   v1.4.0 — 2026-10-08 — workspaceProvenanceLinks(): the candidates for a record a workspace share
 *     link serves to anyone, which the SQL visibility rule cannot see (aiprov E1). No migration.
 *   v1.3.0 — 2026-10-08 — Facets carry the minted reason and the medium; the list filter is
 *     `unreviewedPublicOnly`, and the label is decided by the report, not read from the stored block.
 *   v1.2.0 — 2026-08-01 — TARGET-058 Phase 8. aiProvenanceFacets() + listAiProvenance(): the
 *     read side the operator report, the unlabelled-content sweep and the per-owner view need.
 *     Counted in SQL, because a capped page would turn "how many public items carry no label" into
 *     a number that silently means "how many in the first page", which reads as coverage.
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 2. publiclyLinkedProvenanceIds(): visibility follows the
 *     content instead of being a stored, caller-settable flag on the record.
 *   v1.0.0 — 2026-08-01 — TARGET-058 Phase 1.
 */
import type {
  AiProvenanceRecordRow, AiProvenanceHashQuery,
  AiProvenanceFacet, AiProvenanceFacetQuery, AiProvenanceListQuery, AiProvenanceActivity,
} from '../interface.js';
import type { AccountHold } from '../account-hold.js';
import type { AiProvenanceHashRow } from '../types/ai-provenance.js';

/** Which of a person's records pseudonymiseAiProvenance rewrites: the named ones, or those stored up to a time. */
export type AiProvenancePick = { ids: string[] } | { storedUpTo: string };

export interface AiProvenanceRepository {
  /** With `hold`, stores what the hold settles on in the same transaction (../account-hold.ts). */
  createAiProvenance(row: AiProvenanceRecordRow, hold?: AccountHold<AiProvenanceRecordRow>): Promise<void>;

  /**
   * Write an erasure's pseudonym as the owner and the principal of an erased person's records that were
   * stored beside the erasure or after it, of those `pick` names. The erasure does the same to every
   * record it sees, in its transaction, and matches the person the same way: by the account name, the
   * GHIIs and the principals that acted for them. The statement itself stays as it was. The number of
   * records changed.
   */
  pseudonymiseAiProvenance(name: string, ghiis: string[], pseudonym: string, pick: AiProvenancePick): Promise<number>;

  /**
   * Resolve by id. Applies NO authorization — the calling route must compare `ownerGhii` against
   * `resolveIdentity()` and return an IDENTICAL 404 for "absent" and "not yours".
   */
  getAiProvenance(id: string): Promise<AiProvenanceRecordRow | undefined>;

  /**
   * Resolve MANY ids in one query — the batch form of getAiProvenance(), for a surface that reads a
   * page of items and needs the record attached to each.
   *
   * It exists because the alternative is an N+1 that grows with the content, not with the traffic: a
   * workspace read, an MCP read tool and a listing all fetch a page of records and then one
   * provenance lookup PER record. Applies no authorization either — same contract as the singular
   * form: the caller has already decided the items are readable, and provenance travels with the
   * content it describes. Missing ids are simply absent from the result; order is not guaranteed.
   */
  getAiProvenanceMany(ids: string[]): Promise<AiProvenanceRecordRow[]>;

  /**
   * The hash-keyed detection lookup: "did this node produce these exact bytes?". Filtering happens
   * in SQL — publicly linked records always, plus the caller's own when `query.ownerGhii` is given —
   * so a third party's non-public row never reaches the process at all.
   *
   * The order uses nothing a declarer writes (security review portion 51, F-e2e0461187): first a record
   * whose generation this node observed, then the caller's own, then the accounts by when each one's
   * first record of this hash was stored. Within an account the newest record comes first, because a
   * correction is a new record, and another account shows at most HASH_RECORDS_PER_ACCOUNT, observed
   * and stated ones counted apart. Each row says when its account's first record was stored
   * (`accountFirstAt`), the hidden ones counted. `total` counts every matching record, shown or not.
   */
  findAiProvenanceByHash(contentHash: string, query?: AiProvenanceHashQuery): Promise<{ items: AiProvenanceHashRow[]; total: number }>;

  /**
   * THE visibility rule, in one query: of these provenance ids, which describe content that ANY
   * anonymous reader can currently read?
   *
   * A record is publicly resolvable exactly when some item pointing at it is itself public — a
   * public memory record (which is also how workspace records, agent faces and WebMCP manifests are
   * stored) or a published, unparked, unhidden, code-free app. Publishing the content makes its
   * record resolvable; making the content private again takes it back to the identical 404. There
   * is no second visibility concept to keep in sync, and no flag a caller could set to publish a
   * statement about content nobody may read.
   *
   * Returns the subset that is public, in no particular order. An empty input returns empty.
   */
  publiclyLinkedProvenanceIds(ids: string[]): Promise<string[]>;

  /**
   * The counts behind the operator transparency report, the scheduled sweep and the per-owner view:
   * every record grouped by what it says, whether its content is public, and whether a label was
   * owed — computed in SQL rather than by paging rows into memory.
   *
   * SQL and not a JS roll-up on purpose. A capped page would make "how many public items carry no
   * label" a number that silently means "how many in the first 5000 I looked at", and a compliance
   * report that quietly truncates is worse than no report: it reads as coverage. This returns the
   * whole population, one row per distinct combination.
   */
  aiProvenanceFacets(query?: AiProvenanceFacetQuery): Promise<AiProvenanceFacet[]>;

  /**
   * Who generated what, as counts: every record in scope grouped by its principal, its generator's
   * pipeline and model, whether its content is public now and whether a person reviewed it. The
   * register draft reads it to say which agent publishes and which app ran which model. Counted in
   * SQL over the whole population for the reason the facets are: a page of the newest records
   * answers for the newest records only.
   */
  aiProvenanceActivity(query?: AiProvenanceFacetQuery): Promise<AiProvenanceActivity[]>;

  /**
   * Records themselves, newest first, for the two surfaces that show a LIST rather than a count:
   * the sweep's notification (what exactly is unlabelled) and the owner's own "what my agents
   * published" view.
   *
   * `unreviewedPublicOnly` is the population the sweep and the report's detail list decide about —
   * a record whose content is publicly readable and where nobody reviewed the substance. Whether
   * each one owes a label is decided by the caller for the content as it is now, not read from the
   * block stored at mint (services/transparency/transparency-report.ts).
   */
  listAiProvenance(query?: AiProvenanceListQuery): Promise<{ items: AiProvenanceRecordRow[]; total: number }>;

  /**
   * The CANDIDATES for the workspace-share half of the visibility rule: the published workspace
   * records (`organism.{org}.w.{ws}.{namespace}.{id}.latest`, not deleted, not archived) that carry
   * one of these records (`ids`) or a record with this content hash (`contentHash`). A share link
   * serves such a record to anyone without changing its stored visibility, so the SQL rule above
   * cannot see it; whether the share actually opens a candidate is decided in
   * services/workspace/shared-provenance.ts, by the same collectors the share routes serve with. Applies no
   * authorization: a candidate is not an answer. At most `limit` rows (default 200, at most 1000).
   * The candidates of a hash come in the order of findAiProvenanceByHash, at most
   * HASH_LINKS_PER_ACCOUNT of each account; those of ids in the order of the ids and the keys.
   *
   * `scan` asks for every candidate in a report's population instead: the records of one owner
   * (`ownerGhii`) or of the node, generated since a day (`since`), that the SQL rule does NOT count
   * public, so a report can add those a share opens without counting any twice. At most `limit`
   * rows, up to 5000. `keyPrefixes` narrows a scan to the records whose key starts with one of
   * them (`organism.{org}.w.{ws}.`, at most 200); an empty list matches nothing.
   */
  workspaceProvenanceLinks(query: {
    ids?: string[]; contentHash?: string; limit?: number;
    scan?: { ownerGhii?: string; since?: string; keyPrefixes?: string[] };
  }): Promise<WorkspaceProvenanceLink[]>;

  /**
   * The CANDIDATES for the served-page half of the visibility rule: the records carried by a stored
   * file that is not public itself and whose key has one of these shapes (it starts with `prefix` and
   * ends with `suffix`), and that the SQL rule above does not count public. A welcome page is such a
   * file: owner-only, and served to anyone while its switch is on, which is decided in
   * services/page-provenance/served-page.ts. With `contentHash` only records about those bytes; with `scan`
   * only a report's population. Applies no authorization: a candidate is not an answer. At most
   * `limit` ids (default 200, at most 5000), newest first.
   */
  fileProvenanceIds(query: {
    keys: Array<{ prefix: string; suffix: string }>; contentHash?: string; limit?: number;
    scan?: { ownerGhii?: string; since?: string };
  }): Promise<string[]>;
}

/**
 * One published workspace record that carries a provenance record (workspaceProvenanceLinks). The
 * candidates of a hash also say when the first candidate of their account was stored, as
 * AiProvenanceHashRow does.
 */
export interface WorkspaceProvenanceLink { provenanceId: string; ownerGaii: string; key: string; accountFirstAt?: string }
