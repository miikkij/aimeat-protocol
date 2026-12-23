/**
 * @file public/js/services/seeded-text.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The reader's language for the texts AIMEAT ships in English and stores as data: the
 *   bundled packages, the AI functions of the aimeat-functions package and the two basic agents. A
 *   stored text is shown in the page's language when it still equals the shipped English text, which
 *   is the `seeded.*` value in locales/en.json; a text its owner or author changed, and a shipped
 *   text that has no key yet, are shown as stored. Display only: the API, the store, an install and
 *   every text written for an AI keep the stored English. test/unit/seeded-text.test.ts holds the
 *   English values to the definitions in src/data/ and the other languages to having every key.
 * @structure seededText(kind, id, field, stored) · packageText · packageName · packageSummary · packagePart ·
 *   packageSheetText · functionText · basicAgentText
 * @usage import { packageText, functionText } from '/js/services/seeded-text.js';
 *        packageText(p.packageGroupId, 'title', p.title)
 * @version-history
 *   v1.1.0 — 2026-12-23 — packageSheetText: the outcome and the prompts of a package's sheet. packageName:
 *     the listing's title where a bundled package gives only its identifier as its name.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { t, tEn } from '/js/i18n.js';

/** The page's language for one stored text when it is the shipped English one, else the text as stored. */
export function seededText(kind, id, field, stored) {
  if (!stored || !id) return stored;
  const key = `seeded.${kind}.${id}.${field}`;
  // t() first: it notes a key asked for before the later locale part arrived, and the page draws again.
  const shown = t(key);
  return tEn(key) === stored ? shown : stored;
}

/** The package name in a group id: `digital-signage::alice` → `digital-signage`. */
const packageOf = (groupId) => String(groupId || '').split('::')[0];
/** The function name in a capability id: `aifn:alice@node/classify` → `classify`. */
const functionOf = (capId) => (String(capId || '').startsWith('aifn:') ? String(capId).split('/').pop() : '');

/** A bundled package's `title` (its listing's), `summary` (the package's own description) or `description` (its listing's). */
export const packageText = (groupId, field, stored) => seededText('package', packageOf(groupId), field, stored);

/**
 * A package's name where the record holds only the identifier (`digital-signage`): the bundled
 * package's title in the page's language. A name somebody gave, and the name of a package that is not
 * this AIMEAT's own (`::system`), are shown as stored.
 */
export function packageName(groupId, stored) {
  const key = `seeded.package.${packageOf(groupId)}.title`;
  const shown = t(key);
  return groupId === `${stored}::system` && tEn(key) !== key ? shown : packageText(groupId, 'title', stored);
}

/** A package's description, whichever of its two the record holds: the package's own or its listing's. */
export function packageSummary(groupId, stored) {
  const own = packageText(groupId, 'summary', stored);
  return own === stored ? packageText(groupId, 'description', stored) : own;
}

/** The label of one part of a bundled package; a part that is an AI function has the function's own title. */
export function packagePart(groupId, partId, label) {
  const own = packageText(groupId, `part.${partId}`, label);
  return own === label ? seededText('fn', partId, 'title', label) : own;
}

/**
 * The author's own part of a bundled package's "what you get" sheet, as the server gives it: `outcome`
 * (what the person gets, in one sentence) and `prompts` (what to ask their AI after the install).
 */
export const packageSheetText = (groupId, sheet) => ({
  outcome: packageText(groupId, 'sheet.outcome', sheet?.outcome),
  prompts: (sheet?.prompts ?? []).map((p, i) => packageText(groupId, `sheet.prompt.${i + 1}`, p)),
});

/**
 * One text of a shipped AI function, by its capability id: `title`, `summary`, `situation` (when to
 * use it), `usedFor` (its data map) or `in.<field>` (what an input field is). Any other capability's
 * text is returned as stored.
 */
export const functionText = (capId, field, stored) => seededText('fn', functionOf(capId), field, stored);

/** A basic agent's description, by the agent's name. */
export const basicAgentText = (name, stored) => seededText('agent', name, 'description', stored);
