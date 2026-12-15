/**
 * @file embed/strings.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words of the host bridge's two dialogs (sign in first, and allow), taken from the
 *   `embed` block of the platform's own locales/*.json at bundle time, and the lookup that fills in
 *   their {{placeholders}}. A PURE module: a unit test checks every key the dialogs use resolves in
 *   all three languages.
 * @structure STRINGS — { en, fi, es } · LANGS · pick(key, lang, vars)
 * @usage import { pick } from './strings.js';  pick('consent.allow', 'fi')
 * @version-history
 *   v1.0.0 - 2026-12-15 - Initial: the host side of msc-host/1.
 */
import { embed as EN } from '../../../../locales/en.json';
import { embed as FI } from '../../../../locales/fi.json';
import { embed as ES } from '../../../../locales/es.json';

/** The dialog strings, per language. */
export const STRINGS = { en: EN, fi: FI, es: ES };

/** The languages the dialogs speak. */
export const LANGS = ['en', 'fi', 'es'];

/**
 * A dialog string by its dotted key inside the `embed` block, in `lang`, falling back to English and
 * then to the key itself. `{{name}}` is replaced by `vars.name`.
 * @param {string} key   e.g. 'consent.allow'
 * @param {string} lang
 * @param {Record<string, string>} [vars]
 * @returns {string}
 */
export function pick(key, lang, vars) {
  const path = key.split('.');
  /** @type {string} */
  let text = key;
  for (const bundle of [STRINGS[lang], STRINGS.en]) {
    const v = path.reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), /** @type {any} */ (bundle));
    if (typeof v === 'string') { text = v; break; }
  }
  return text.replace(/\{\{(\w+)\}\}/g, (m, name) => (vars && typeof vars[name] === 'string' ? vars[name] : m));
}
