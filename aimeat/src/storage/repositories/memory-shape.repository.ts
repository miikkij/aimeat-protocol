/**
 * @file src/storage/repositories/memory-shape.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Backend-agnostic contract for memory reads that select rows by the SHAPE of their key
 *   or of their value, with the filter, the order and the window taken in SQL. Each method answers
 *   what an existing read answered after it had loaded every row with its value and filtered in
 *   JavaScript; the reads differ only in what leaves the database.
 *
 *   INBOX ROWS. A per-owner set of small records under one prefix, each an object with an `id` and a
 *   `read` flag: the notification inbox (services/notify.ts, keys `notif.<ISO>.<id8>`). A row counts
 *   when its value is an object whose `id` is truthy in JavaScript; it is unread when its `read` is
 *   falsy in JavaScript. Both tests are made in SQL with JavaScript's truthiness rules for every JSON
 *   type, so the counts equal what `rows.filter(r => r.value?.id)` and `.filter(v => !v.read)` gave.
 *   The order is the key's: an inbox key is `<prefix><time>.<id>`, so the key without its last segment
 *   descending, ties in key order. For the notification inbox that is `value.createdAt` newest first,
 *   the order the bell has always shown (storage/inbox-order.ts says why the two are the same).
 *
 *   KEY SHAPE. Every owner's rows whose key starts with `prefix` and ends with `suffix`, in the order
 *   and with the filters of listAllMemory (key, then owner; live, not archived, not in the bin).
 *   Optionally a literal `infix` between them and one top-level value field equal to a string.
 * @structure InboxCounts · InboxRowOpts · KeyShapeOpts · MemoryShapeRepository
 * @usage implemented by both storage providers (methods/memory-shape.ts); called through Storage.
 * @version-history
 *   2026-12-29 — newestMemoryChange: the newest updatedAt under a prefix, beside countMemory, so a
 *     live subscriber's key-prefix gate sees an in-place update (aimeat-live 1.4.0).
 *   2026-12-16 — KeyShapeOpts.valueContains and .includeArchived: the app delete's AI settings step reads
 *     only the records that name the app's filename, archived ones included (security review portion 23,
 *     F-824f202dd5).
 *   v1.1.0 — 2026-12-03 — KeyShapeOpts.infix and .valueEquals: the skills registry reads only the
 *     manifests it answers with (an app's bound skills, an organism's workspace skills) instead of a
 *     2000-row window of every row under the prefix, which cut late-sorting skills without a word.
 *   v1.0.0 — 2026-11-04 — Initial (codebase analysis 2026-11-03, item C7): the notification bell and
 *     the app-tool scan read only the rows they answer with.
 */
// From the type's own file, not ../interface.ts, which imports this one: no import cycle.
import type { MemoryRecord } from '../types/commerce.js';

/** How many inbox rows an owner has, and how many of them are unread. */
export interface InboxCounts {
  total: number;
  unread: number;
}

export interface InboxRowOpts {
  /** At most this many rows. Omitted: every row. */
  limit?: number;
  /** Only the rows whose `read` is falsy. */
  unreadOnly?: boolean;
  /**
   * Only the rows whose key ends with `.<suffix>` for one of these. Matched literally (no wildcard).
   * An empty list selects nothing.
   */
  keySuffixes?: string[];
}

export interface KeyShapeOpts {
  /** Only rows with this visibility. */
  visibility?: string;
  /** At most this many rows, taken after every filter. Omitted: every row. */
  limit?: number;
  /**
   * Only keys that hold this literal between `prefix` and `suffix`: the key is
   * `<prefix>…<infix>…<suffix>`. The workspace skill manifests of a whole organism are
   * `organism.<id>.w.` … `.skills.` … `.manifest`, which keeps out the workspaces' own `meta.manifest`.
   */
  infix?: string;
  /**
   * Only rows whose value is an object whose top-level `field` is the string `value`, compared in
   * SQL. `field` is a plain identifier (`[A-Za-z_][A-Za-z0-9_]*`, key-prefix.ts valueField); any other
   * name is refused with an error before a query is built. A value that is not an object, or has no
   * such field, never matches.
   */
  valueEquals?: { field: string; value: string };
  /**
   * Only rows whose value, as its JSON text, holds this literal text (case-sensitive), compared in
   * SQL. A coarse filter that may select more rows than the caller wants, never fewer, for a literal
   * that JSON writes unescaped (letters, digits, `.`, `_`, `-`): an app's filename that a record names
   * as a key or a value (services/app/delete-sweep.ts). An empty string selects every row.
   */
  valueContains?: string;
  /**
   * Archived rows too. An archived row is still resolvable by its key (getMemory), so a sweep that
   * cleans what names a removed thing reaches it as well; rows in the bin stay out.
   */
  includeArchived?: boolean;
}

export interface MemoryShapeRepository {
  /**
   * One owner's inbox rows under `prefix`: value an object with a truthy `id`, newest time first,
   * ties in key order (see the header). Live rows only, not archived, not in the bin.
   */
  listInboxRows(ownerGaii: string, prefix: string, opts?: InboxRowOpts): Promise<MemoryRecord[]>;
  /** The number of rows listInboxRows(ownerGaii, prefix) returns, and how many of them are unread. */
  countInboxRows(ownerGaii: string, prefix: string): Promise<InboxCounts>;
  /**
   * Every owner's rows whose key starts with `prefix` and ends with `suffix` (holding `infix` between
   * them when given, and with `valueEquals` when given), as listAllMemory orders them.
   */
  listAllMemoryByKeyShape(prefix: string, suffix: string, opts?: KeyShapeOpts): Promise<MemoryRecord[]>;
  /**
   * The newest `updatedAt` (ISO 8601) among the rows countMemory(ownerGaiis, opts) counts: under
   * `prefix`, of `visibility`, not archived and not in the bin. Null when there is none. With the
   * count it tells an in-place update from no change (GET /v1/memory?count=true&newest=true).
   */
  newestMemoryChange(ownerGaiis: string[], opts?: { prefix?: string; visibility?: string }): Promise<string | null>;
}
