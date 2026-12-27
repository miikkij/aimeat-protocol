/**
 * @file src/services/stored-files/own-files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The names of the files the content class pipeline stores itself, in one place: a kept
 *   text is `contentclass-text/<24 hex>.txt` and a fingerprint's sections are
 *   `contentclass-profile/<24 hex>.json`, both in the account's own files (facts-store.ts).
 *
 *   The pipeline reads what it keeps back as the words of the item, so only the pipeline writes a file
 *   of exactly this shape: the general write refuses it (stored-files/write.ts). A key that only starts
 *   with `contentclass-` is a person's own file name and stays free to write. Deleting either stays open.
 *
 *   No import here, so the file write, the arrival hook, the scan and the store share it without a cycle.
 * @structure OWN_FILE_PREFIX · TEXT_PREFIX · PROFILE_PREFIX · NOT_READ_PREFIXES · isPipelineFileKey ·
 *   PIPELINE_FILE_REFUSAL
 * @usage if (isPipelineFileKey(key)) return refusal;
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: the key shapes from facts-store.ts and the skipped prefixes from
 *     intake.ts and scan.ts, which each had a list (security review portion 41, F-fe9e7db167).
 */

/** Every file the pipeline stores starts with this. Reading one of them would make a new one. */
export const OWN_FILE_PREFIX = 'contentclass-';
export const TEXT_PREFIX = 'contentclass-text/';
export const PROFILE_PREFIX = 'contentclass-profile/';

/** Files that neither an arrival nor a scan reads: the pipeline's own and an app's pictures. */
export const NOT_READ_PREFIXES: readonly string[] = [OWN_FILE_PREFIX, 'apps/icons/', 'apps/screenshots/'];

const OWN_TEXT_KEY = /^contentclass-text\/[0-9a-f]{24}\.txt$/;
const OWN_PROFILE_KEY = /^contentclass-profile\/[0-9a-f]{24}\.json$/;

/** Whether a key has exactly the shape the pipeline gives its own files. */
export function isPipelineFileKey(key: string): boolean { return OWN_TEXT_KEY.test(key) || OWN_PROFILE_KEY.test(key); }

/** The answer to a general write to such a key. */
export const PIPELINE_FILE_REFUSAL = 'This key is one the node gives the text or the fingerprint it keeps of another file. '
  + 'Only the node writes it, because it is read back as that file\'s words. Any other key under the same folder is free to use.';
