/**
 * @file src/storage/types/ai-provenance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stored form of an AI provenance record — the ADDRESSABLE half of the two-layer
 *   design. The other half is ATTACHED: `MemoryRecord.aiProvenanceId` points at a row here, so the
 *   statement travels with the item as well as living outside it. Both exist deliberately: strip the
 *   served document and the addressable record survives; take the record offline and the in-band
 *   reference survives. That redundancy is the Code of Practice's two-layer logic and also plain
 *   resilience — picking only one is the expensive mistake.
 *
 *   The canonical DOCUMENT is `record` (an `aimeat.provenance/v1`, camelCase, served verbatim). The
 *   columns beside it are AIMEAT's own authorization + lookup metadata, NOT part of the spec:
 *   `ownerGhii` decides who may resolve a record privately, and `contentHash` is the join key a
 *   third party can use without us having given them an identifier. Only `contentHash` is
 *   duplicated out of the document, and it is projected from it on write so the two cannot disagree.
 *
 *   THERE IS NO `visibility` COLUMN, DELIBERATELY. Provenance visibility FOLLOWS THE CONTENT: a
 *   record is resolvable by anyone exactly when some item that points at it is itself publicly
 *   readable, and it stops being resolvable the moment that item stops being public. Storing a flag
 *   would create a second visibility concept that has to be kept in sync with the first, and letting
 *   a caller set one would be a way to publish a statement about content nobody may read. The link
 *   direction is item → record (`MemoryRecord.aiProvenanceId`, `AppRecord.aiProvenanceId`), so the
 *   question is answered by ONE query — see publiclyLinkedProvenanceIds() in the repository.
 * @structure
 *   - PUBLICLY_LINKED_CONTAINERS — the containers the derived-visibility rule must cover
 *   - AiProvenanceRecordRow — one stored provenance record
 *   - AiProvenanceHashQuery — the filter for the public hash lookup
 *   - AiProvenanceHashRow — what that lookup answers
 *   - HASH_RECORDS_PER_ACCOUNT · HASH_LINKS_PER_ACCOUNT — how much of one account the lookup reads
 * @usage
 *   import type { AiProvenanceRecordRow } from '../storage/interface.js';
 * @version-history
 *   v1.8.0 — 2026-12-23 — AiProvenanceHashRow: the hash lookup answers when each account's first record
 *     was stored (security review portion 51, change-prover).
 *   v1.7.0 — 2026-12-23 — The two per-account limits of the hash lookup (security review portion 51, F-e2e0461187).
 *   v1.6.0 — 2026-11-26 — The list filters `facts` and `noTotal`: the unlabelled list reads its rows
 *     in one statement, and a paged read that ignores the count does not run it.
 *   v1.5.0 — 2026-10-28 — The list filter `publicOnly`: public content, reviewed or not (the
 *     register draft's "does this publish").
 *   v1.4.0 — 2026-10-08 — `storage_files` joins the list: a public stored file is served to anyone
 *     at /v1/pub, and its record answered 404 to the same visitor.
 *   v1.4.0 — 2026-10-08 — A facet carries the minted `reason` and the record's `mediaKind`, so the
 *     report decides each label for the content as it is now; the list filter is
 *     `unreviewedPublicOnly` (it no longer reads the stored `required`).
 *   v1.3.0 — 2026-08-01 — TARGET-058 Phase 9 step 0. `board_posts` joins the list: a post on a public
 *     board is served unauthenticated, so leaving it out meant the one surface an anonymous visitor
 *     reads had a record that would not resolve for them. Agent messages got the same column in the
 *     same change and deliberately did NOT join the list — they are private, like direct messages.
 *   v1.2.0 — 2026-08-01 — TARGET-058 Phase 8. PUBLICLY_LINKED_CONTAINERS: the maintenance obligation
 *     the derived-visibility design created, written down where `pnpm check:ai-disclosure` enforces it.
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 2. `visibility` removed: it is derived from the linked
 *     content, not stored and never caller-settable.
 *   v1.0.0 — 2026-08-01 — TARGET-058 Phase 1.
 */
import type { AiProvenance } from '../../models/ai-provenance-schemas.js';

/**
 * THE list of containers that can make content publicly readable, and therefore the list the
 * derived-visibility rule has to cover.
 *
 * This is the maintenance obligation that "visibility follows the content" creates, written down
 * where it can be enforced. A record is anonymously resolvable exactly when some item pointing at it
 * is public — so a NEW publishing route whose table is not in this list leaves every provenance
 * record it produces silently private. Nothing breaks; the label simply fails to resolve, which
 * reads to a visitor as "no provenance", which is the one thing this programme exists to prevent.
 *
 * `pnpm check:ai-disclosure` asserts that BOTH storage providers' `PUBLICLY_LINKED` predicates cover
 * exactly these containers, and that the two agree with each other. Adding a publishing route means
 * adding an entry here and a clause in both predicates, in the same change.
 */
export const PUBLICLY_LINKED_CONTAINERS = [
  {
    /** Memory records — and so also workspace records, agent faces and WebMCP tool manifests. */
    name: 'memory',
    sqliteTable: 'memory',
    postgresTable: '"Memory"',
    publicWhen: "visibility = 'public'",
  },
  {
    /** Published apps: served to anyone who asks, so not parked, not operator-hidden, no access code. */
    name: 'apps',
    sqliteTable: 'apps',
    postgresTable: '"App"',
    publicWhen: 'not parked, not operator-hidden, no access code',
  },
  {
    /**
     * Board posts and replies on a PUBLIC board. `GET /v1/boards/:boardId/posts` takes no auth, so a
     * post there is readable by a stranger and its provenance must resolve for that same stranger.
     * The visibility lives on the BOARD, not on the post, so the predicate joins.
     */
    name: 'board_posts',
    sqliteTable: 'board_posts',
    postgresTable: '"BoardPost"',
    publicWhen: "the post's board has visibility = 'public'",
  },
  {
    /**
     * Stored files: a public one is served to anyone at GET /v1/pub/{owner}/{key}, so a speech clip,
     * a generated picture or a data package descriptor made public must have a record that resolves
     * for the same stranger.
     */
    name: 'storage_files',
    sqliteTable: 'storage_files',
    postgresTable: '"StorageFile"',
    publicWhen: "visibility = 'public'",
  },
] as const;

export interface AiProvenanceRecordRow {
  /** Node-local id. A convenience handle — the content hash is the real join key. */
  id: string;
  /** Whose account this belongs to (always a GHII). The authorization key for a private resolve. */
  ownerGhii: string;
  /** The principal the generation ran for, or that declared it: GHII | GAII | GEAI. */
  principal: string;
  /** `sha256:<64 lower-case hex>` of the exact bytes, or null when the declarer supplied none. */
  contentHash: string | null;
  /** Copied out of the document for ordering/index purposes. */
  generatedAt: string;
  /** When the ROW was written, which is not necessarily when the content was generated. */
  createdAt: string;
  /** The canonical `aimeat.provenance/v1` document, served verbatim. */
  record: AiProvenance;
}

/** Shared filters for the report/sweep/owner reads. Every field narrows; omit all for the whole node. */
export interface AiProvenanceFacetQuery {
  /** Restrict to one account — the per-owner view. */
  ownerGhii?: string;
  /** ISO timestamp; records generated at or after it. The trend window. */
  since?: string;
}

/** One distinct combination of what a record says, and how many records fall in it. */
export interface AiProvenanceFacet {
  /** `none` | `light-review` | `editorial-control` | `full-human`, as stored in the document. */
  humanInvolvement: string;
  /** `original` | `assisted` | `synthesized` | `ai-generated`. */
  level: string;
  /** `YYYY-MM-DD` of `generatedAt` — the trend axis. */
  day: string;
  /** Is the content this record describes readable by an anonymous visitor right now? */
  publiclyLinked: boolean;
  /** Does the record's pre-rendered `disclosure` block say a label was required AT MINT? */
  disclosureRequired: boolean;
  /** The reason recorded at mint (`disclosure.reason`), or null. It carries the publisher's
   *  declarations a serve-time decision reads back (services/ai-provenance/disclosure-served.ts). */
  reason: string | null;
  /** The record's `mediaKind`, or null for a record that does not state one. */
  mediaKind: string | null;
  count: number;
}

/**
 * One distinct combination of who generated, through what and on which model, whether the content
 * is public and whether a person reviewed it, and how many records fall in it (aiProvenanceActivity).
 */
export interface AiProvenanceActivity {
  /** The principal that produced the content, as the record's row names it. */
  principal: string;
  /** `record.generator.pipeline`, or null for a record that names none. A call by an app is `owner/filename`. */
  pipeline: string | null;
  /** `record.generator.model`, or null. */
  model: string | null;
  /**
   * Is the content this record describes readable by an anonymous visitor right now? The figures an
   * agent keeps of its own runs (agents.<name>.statistics.*) are not counted: anyone can read them,
   * and they are not something the agent publishes.
   */
  publiclyLinked: boolean;
  /** A person was recorded reviewing the substance: `editorial-control` or `full-human`. */
  reviewed: boolean;
  count: number;
}

export interface AiProvenanceListQuery extends AiProvenanceFacetQuery {
  /**
   * Only records whose content is public and where nobody reviewed the substance: the population
   * the sweep decides about. Whether each one owes a label is decided for its content as it is now
   * (services/transparency/transparency-report.ts), not read from the block stored at mint.
   */
  unreviewedPublicOnly?: boolean;
  /**
   * Only records whose content an anonymous visitor can read right now, reviewed or not. The
   * register draft reads it to answer "does this publish": a record existing says only that
   * something was generated, and on a node whose apps are all parked that answer was "yes".
   */
  publicOnly?: boolean;
  /**
   * Only records whose facts equal one of these, as a facet names them (`unstated` is an absent
   * `humanInvolvement` or `level`, null an absent `mediaKind` or reason). The unlabelled list passes
   * the combinations the facets counted as unlabelled, so the rows come back in one statement
   * however many labelled rows are newer. An empty list matches nothing.
   */
  facts?: AiProvenanceFacts[];
  /**
   * The caller does not read `total`: the count statement is not run and `total` is -1. A paged
   * read that asked for it ran the same count once per page.
   */
  noTotal?: boolean;
  /**
   * Keyset cursor: only records older than this one, in the list's own order (generatedAt, then id,
   * both descending). A reader that walks the whole list passes the last row of the page before, so
   * each page costs the same; with an offset the database skipped every earlier row again, and 413
   * pages of one account took 108 seconds (the owner export, 2026-11-26). `offset` is ignored with it.
   */
  before?: { generatedAt: string; id: string };
  limit?: number;
  offset?: number;
}

/** The four facts of a record that decide whether its public content owes a label (a facet's, without the day). */
export type AiProvenanceFacts = Pick<AiProvenanceFacet, 'humanInvolvement' | 'level' | 'mediaKind' | 'reason'>;

/**
 * How many records of one account the hash lookup shows for one hash, not counting the caller's own: a
 * declaration names a hash without the bytes, so one account may state many records about the same one
 * (security review portion 51, F-e2e0461187). The newest are shown, since a correction is a new record.
 */
export const HASH_RECORDS_PER_ACCOUNT = 3;

/** The same limit for the share candidates of one hash, which are asked before anyone is shown them. */
export const HASH_LINKS_PER_ACCOUNT = 50;

/**
 * A record as the hash lookup answers it, with when the FIRST record of its account about this hash was
 * stored, counted over every record the lookup chose from. An account shows only its newest few, so a
 * caller that puts these in one order with other records cannot work it out from the rows.
 */
export interface AiProvenanceHashRow extends AiProvenanceRecordRow { accountFirstAt: string }

/** Filter for the hash lookup. `ownerGhii` widens a public-only read to include the caller's own. */
export interface AiProvenanceHashQuery {
  /** Restrict to records the caller owns, in ADDITION to every publicly linked one. Omit for public-only. */
  ownerGhii?: string;
  limit?: number;
}
