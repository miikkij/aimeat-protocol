/**
 * @file src/storage/types/app-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rows of an app's own space (`app:<appId>`): what the app's users append in their
 *   own name, such as a leaderboard's scores or a guest book's entries. One table, `app_rows`, beside
 *   the workspace rows and apart from them (app space spec §7 and §18, Development doc-mxeh7z642pg1:
 *   user rows live in a table of their own and share the row validation code with workspace rows,
 *   which are not touched).
 *
 *   A ROW HAS AN AUTHOR. `author` is the person in whose name the row was written (a GHII), never
 *   an agent or an app: erasing that person's account removes every row with their name
 *   (deleteAppRowsByAuthor), and a reader learns whether a row is their own without learning whose
 *   the other rows are. `writtenBy` is the exact principal that wrote it.
 *
 *   `rank` is the number a space orders by (its declared `rankBy` field), held as a real column so a
 *   leaderboard is one indexed read, best first, and never a scan of every row's body.
 * @structure AppRowRecord · AppRowFilter · AppRowPage · AppRowStats · AppRowRepository
 * @usage import type { AppRowRecord } from '../storage/interface.js';
 * @version-history
 *   2026-12-13 — listAppRowsByAuthor: the rows a person wrote in any app, a page at a time, for their
 *     data export.
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 2, wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */

/** One row as stored. */
export interface AppRowRecord {
  /** Surrogate key, unique across the table. Never shown to a caller. */
  id: string;
  /** `app_<uuidv7>` (utils/app-id.ts). */
  appId: string;
  /** The live side, or the draft side a preview link works on. */
  side: 'live' | 'draft';
  /** The row space's name, as the app's data map declares it. */
  space: string;
  /** Caller-visible id, unique within (appId, side, space). */
  rowId: string;
  /** The person in whose name the row was written (GHII). */
  author: string;
  /** The exact principal that last wrote it: the person, their agent, or the app's token for them. */
  writtenBy: string;
  /** The space's declared index fields, in `indexOn` order; '' for none. */
  k1: string;
  k2: string;
  k3: string;
  /** The space's `rankBy` field as a number, or null when the space ranks nothing or the row has none. */
  rank: number | null;
  /** When it happened in the world. Defaults to the write time. */
  occurredAt: string;
  createdAt: string;
  updatedAt: string;
  body: Record<string, unknown>;
  /** Serialised size of `body`. */
  bytes: number;
}

/** One page of a row space. */
export interface AppRowFilter {
  appId: string;
  side: 'live' | 'draft';
  space: string;
  k1?: string;
  k2?: string;
  k3?: string;
  /** Only this person's rows. */
  author?: string;
  /** Inclusive bounds on `occurredAt`. */
  since?: string;
  until?: string;
  /** Exclusive lower bound on `updatedAt`. */
  changedSince?: string;
  /**
   * 'desc' (newest first, the default) and 'asc' walk `occurredAt`; 'rank-desc' (best first) and
   * 'rank-asc' walk `rank` and leave out a row without one.
   */
  order?: 'asc' | 'desc' | 'rank-desc' | 'rank-asc';
  limit?: number;
  cursor?: string;
}

export interface AppRowPage {
  rows: AppRowRecord[];
  /** Null on the last page. */
  cursor: string | null;
}

/** What one row space holds, answerable without reading a row. */
export interface AppRowStats {
  side: 'live' | 'draft';
  space: string;
  rows: number;
  bytes: number;
  /** Newest `createdAt`, null on an empty space. */
  lastWriteAt: string | null;
}

export interface AppRowRepository {
  /**
   * Insert rows as one statement. A repeated (appId, side, space, rowId) replaces the stored row's
   * content and keeps its `id`, `author` and `createdAt`.
   */
  appendAppRows(rows: AppRowRecord[]): Promise<void>;
  /** The stored rows among `rowIds`, in one statement. */
  getAppRowsByIds(appId: string, side: 'live' | 'draft', space: string, rowIds: string[]): Promise<AppRowRecord[]>;
  /** One page, keyset-cursored. */
  listAppRows(filter: AppRowFilter): Promise<AppRowPage>;
  /** True when a row was there to remove. */
  deleteAppRow(appId: string, side: 'live' | 'draft', space: string, rowId: string): Promise<boolean>;
  /** Keep the newest `keep` rows of one space by `createdAt`, remove the rest. Returns the count removed. */
  trimAppRows(appId: string, side: 'live' | 'draft', space: string, keep: number): Promise<number>;
  /** How many rows one space holds; with `author` and `since`, how many that person wrote since then. */
  countAppRows(q: { appId: string; side: 'live' | 'draft'; space: string; author?: string; since?: string }): Promise<number>;
  /** Count, bytes and the last write of every row space of one app, both sides. */
  appRowStats(appId: string): Promise<AppRowStats[]>;
  /** Every row of one app, both sides (the app or its space was deleted). Returns the count. */
  deleteAppRowsOfApp(appId: string): Promise<number>;
  /** Every row this person wrote in any app (the person's account was erased). Returns the count. */
  deleteAppRowsByAuthor(author: string): Promise<number>;
  /**
   * The rows deleteAppRowsByAuthor deletes, a page at a time in `id` order, strictly after `after`:
   * every row this person wrote in any app, for their data export.
   */
  listAppRowsByAuthor(author: string, page: { after?: string; limit: number }): Promise<AppRowRecord[]>;
}
