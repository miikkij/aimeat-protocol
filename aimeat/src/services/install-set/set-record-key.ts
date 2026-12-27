/**
 * @file src/services/install-set/set-record-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an applied install set's record is kept, and the spec it carries: the key in
 *   NS_INSTALL_SETS for an owner and a set's local group, and the spec word that says a stored value
 *   is such a record. Moved out of set-apply.ts unchanged, so the app catalogue's state
 *   (packages/catalogue/default-repository.ts) can read whether a set is installed without importing
 *   the apply, which imports the package pull, which imports the catalogue.
 * @structure RECORD_SPEC · appliedRecordKey(owner, localGroupId) · ownerRecordPrefix(owner)
 * @usage import { appliedRecordKey, RECORD_SPEC } from './set-record-key.js';
 * @version-history
 *   2026-12-21 — ownerRecordPrefix: the key prefix of one owner's records, so a reader lists one
 *     owner's records and not every record of the node (security review portion 29, F-4dd7f187d2).
 *   v1.0.0 — 2026-12-04 — Moved from set-apply.ts (a pure move).
 */

/** The spec of an applied install set's record. */
export const RECORD_SPEC = 'aimeat.install-set-applied/1';

/** The key prefix of every record of one owner in NS_INSTALL_SETS (appliedRecordKey starts with it). */
export const ownerRecordPrefix = (owner: string): string => `install-sets.${owner}.`;

/** The record's key in NS_INSTALL_SETS, for an owner and the set's local group id. */
export const appliedRecordKey = (owner: string, localGroupId: string): string =>
    `${ownerRecordPrefix(owner)}${localGroupId.replace(/[^a-zA-Z0-9-]+/g, '-')}`;
