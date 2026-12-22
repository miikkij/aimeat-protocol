/**
 * @file src/utils/package-read-scope.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one permission word that names what it opens: `datapackage:read:<name>` reads one
 *   data package of the account the caller acts in, private versions included, and no other package
 *   or file. An app that shows two data products asks for two of these in place of storage:read,
 *   which opens every file the person keeps.
 *
 *   The word is for an app's grant. It is not in SCOPE_VOCABULARY, because that list is finite and
 *   this one has a word per package; an agent keeps storage:read. A name follows PACKAGE_NAME_RE, so
 *   the word has no wildcard form: `datapackage:read:*` is no word of this kind and no app can ask it.
 * @structure PACKAGE_NAME_RE · PACKAGE_READ_PREFIX · packageReadScope(name) · packageOfReadScope(word)
 * @usage if (packageOfReadScope(word)) … // 'security-status' for 'datapackage:read:security-status'
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (wish-dataverkko-sovellukset-k-ytt-v-t-toistensa-datatuotteita-ja-).
 */

/** The name of a data package: 2 to 64 lowercase letters, digits and dashes. */
export const PACKAGE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/;

export const PACKAGE_READ_PREFIX = 'datapackage:read:';

/** The word that reads this one package. */
export const packageReadScope = (name: string): string => `${PACKAGE_READ_PREFIX}${name}`;

/** The package a word reads, or null for every other word. */
export function packageOfReadScope(word: string): string | null {
  if (!word.startsWith(PACKAGE_READ_PREFIX)) return null;
  const name = word.slice(PACKAGE_READ_PREFIX.length);
  return PACKAGE_NAME_RE.test(name) ? name : null;
}
