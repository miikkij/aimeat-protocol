/**
 * @file src/storage/types/classification-audit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stored form of the classification audit log (TARGET-082 V4). A row says that a
 *   reader was shown, used, was refused, or changed the label of one labelled item, in one minute.
 *   The row is a COUNT, not an event: the same reader, the same item and the same action in the same
 *   minute is one row whose `count` grows, so the table grows with distinct (reader, item, minute)
 *   combinations and never with raw reads. An earlier per-read audit (consent audit) reached
 *   1.2 million rows in production; this shape is the answer to that.
 *
 *   The unique address of a row is (minute, reader, action, scope, kind, key). `label`, `readerKind`
 *   and `purpose` are what the latest merge into the row said. `ownerGaii` names the person whose
 *   content it is, for erasure; it is null on organism content, which goes with the organism.
 * @structure ClassificationAuditReaderKind · ClassificationAuditAction · ClassificationAuditRow ·
 *   ClassificationAuditFilter · ClassificationAuditSumFilter · ClassificationAuditSum ·
 *   ClassificationAuditOwnerRename
 * @usage import type { ClassificationAuditRow } from '../storage/interface.js';
 * @version-history
 *   2026-12-28 — ClassificationAuditSum and its filter, and ClassificationAuditOwnerRename (security review portion 88).
 *   2026-12-13 — ClassificationAuditFilter.before: keyset pages, so the account's data export reads the whole log.
 *   v1.3.0 — 2026-11-21 — The action `regulated` (feature audit item 1.3; a text column, no migration).
 *   v1.2.0 — 2026-11-10 — ClassificationAuditFilter.ownerGaiis: many identities' rows in one read.
 *   v1.1.0 — 2026-09-30 — The action `exception`: the exceptions list in the audit (a text column,
 *     so neither provider needs a migration).
 *   v1.0.0 — 2026-09-29 — TARGET-082 V4. Initial.
 */
import type { ContentLabelKind } from './content-labels.js';

/** Who the reader was, in the classification reader's own terms. */
export type ClassificationAuditReaderKind = 'human' | 'ai' | 'system' | 'anonymous';

/**
 * What happened. `shown` and `used` are recorded only for a label with `audit: true`; `refused`
 * (hidden from or refused to a reader) and `changed` (a label set or moved) are always recorded.
 * `exception` is an entry of the exceptions list being made, used or withdrawn (decided 2026-09-30);
 * `purpose` names the exception, the act and its reason. `regulated` is content of a regulated data
 * domain that went to an AI model outside the server, or an exception that opened it
 * (services/compliance/regulated-ai.ts); its label column names the domains (`domain:health`).
 */
export type ClassificationAuditAction = 'shown' | 'used' | 'refused' | 'changed' | 'exception' | 'regulated';

/** One stored audit row. */
export interface ClassificationAuditRow {
  id: string;
  /** ISO 8601 UTC, truncated to the minute: `2026-09-29T10:15:00.000Z`. */
  minute: string;
  /** An owner identity, or `organism:<id>`. The same scope the label row carries. */
  scope: string;
  ownerGaii: string | null;
  kind: ContentLabelKind;
  key: string;
  label: string;
  /** The principal id of the reader. */
  reader: string;
  readerKind: ClassificationAuditReaderKind;
  action: ClassificationAuditAction;
  /** What the content was for: a capability and a model, when the caller knows them. */
  purpose: string | null;
  count: number;
  firstAt: string;
  lastAt: string;
}

/** A filtered read of the log, newest first. `since` compares with `lastAt`. */
export interface ClassificationAuditFilter {
  ownerGaii?: string;
  /** Rows of any of these identities, in one read (an owner's log covers their agents and apps too). */
  ownerGaiis?: readonly string[];
  scope?: string;
  since?: string;
  action?: string;
  /** Rows whose key starts with this: the log of an AI permission (services/classification/permission-gate.ts). */
  keyPrefix?: string;
  /** The last row of the previous page: only rows after it in the read's order (lastAt newest first, then id). */
  before?: { lastAt: string; id: string };
  /** Defaults to 200, capped at 1000. */
  limit?: number;
}

/** Which rows of one scope are added up. `since` compares with `lastAt`. */
export interface ClassificationAuditSumFilter {
  scope: string;
  /** Rows whose key starts with this. */
  keyPrefix: string;
  /** Rows whose label starts with this. */
  labelPrefix: string;
  since?: string;
  /** How many sums, newest first. Defaults to 1000, capped at 5000. */
  limit?: number;
}

/** What one reader did under one key: the counts of its rows added up, by action. */
export interface ClassificationAuditSum {
  reader: string;
  key: string;
  shown: number;
  used: number;
  refused: number;
  /** The newest `lastAt` of the rows added up. */
  lastAt: string;
}

/** Which rows of one owner get another owner value. */
export interface ClassificationAuditOwnerRename {
  ownerGaii: string;
  label: string;
  /** What the rows hold afterwards. */
  to: string;
  /** Only rows whose `lastAt` is earlier than this (ISO). */
  before?: string;
}
