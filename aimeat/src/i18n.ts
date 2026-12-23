/**
 * @file src/i18n.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Server-side i18n core: loads every locales/<tag>.json in LOCALES at startup and
 *   produces bound translation functions with dot-path key resolution, {{var}} interpolation, and
 *   fallback to English for any key a locale has not translated yet.
 *
 * @structure
 *   - LOCALES / DEFAULT_LOCALE / Locale: supported locale set (en, fi, es)
 *   - createT(locale): returns a TFunction that resolves keys, falls back to en, then to the key
 *   - detectLocale(acceptLang): picks best locale from an Accept-Language header
 *   - knownLocale(val): the LOCALES entry a value names, or undefined
 *   - toLocale(val): validates/coerces an arbitrary value to a Locale
 *   - servedPageLocale(req, nodeLocale): ?lang, cookie, the node's language, then the browser's
 *
 * @version-history
 *   2026-12-23 — knownLocale(): every reader here returns the LOCALES entry, never the request's own
 *     text, which reached a file name and a served page (CodeQL #1913-#1916). The answers are the same.
 *   2026-11-09 — resolveFlat() also collects the flat top-level keys under the prefix, as t() reads
 *     them; the setting explanations an AI reads had missed 98 of them (guidance audit 2026-11-09).
 *   2026-11-02 — acceptLanguageLists() and pickedLocale(), for a static front page's language.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 *   v1.1.0 — 2026-08-12 — Spanish (es) added. localeFromCookie now matches any two-letter tag and
 *     validates it against LOCALES, so a fourth language needs one edit here rather than two.
 *   v1.2.0 — 2026-10-02 — A key is looked up flat first ("aipage.off.UNTESTED" as one key), so the
 *     server reads the SPA's flat dotted keys as well as nested ones.
 *   v1.3.0 — 2026-10-31 — servedPageLocale: a served app's marks take the node's own language before
 *     the browser's, as the served libraries do.
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

interface Dict { [key: string]: string | string[] | Dict; }

export type Locale = 'en' | 'fi' | 'es';
export const LOCALES: readonly Locale[] = ['en', 'fi', 'es'] as const;
export const DEFAULT_LOCALE: Locale = 'en';

export type TFunction = (key: string, vars?: Record<string, string | number>) => string;

// Load translations at startup
const translations = new Map<Locale, Dict>();
for (const loc of LOCALES) {
  const raw = readFileSync(join(__dirname, '..', 'locales', `${loc}.json`), 'utf-8');
  translations.set(loc, JSON.parse(raw) as Dict);
}

function resolve(dict: Dict, key: string): string | string[] | undefined {
  // A flat dotted key ("aipage.pv.test"), the way most of the SPA's keys are written, first.
  const flat = dict[key];
  if (typeof flat === 'string' || Array.isArray(flat)) return flat;
  const parts = key.split('.');
  let cur: string | string[] | Dict = dict;
  for (const p of parts) {
    if (typeof cur !== 'object' || cur === null || Array.isArray(cur)) return undefined;
    cur = (cur as Dict)[p];
  }
  if (typeof cur === 'string') return cur;
  if (Array.isArray(cur)) return cur;
  return undefined;
}

function interpolate(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
    name in vars ? String(vars[name]) : `{{${name}}}`
  );
}

/** Create a bound t() function for a locale. Falls back to DEFAULT_LOCALE, then returns key. */
export function createT(locale: Locale): TFunction {
  const dict = translations.get(locale);
  const fallback = locale !== DEFAULT_LOCALE ? translations.get(DEFAULT_LOCALE) : undefined;
  return (key: string, vars?: Record<string, string | number>): string => {
    let val = dict ? resolve(dict, key) : undefined;
    if (val === undefined && fallback) val = resolve(fallback, key);
    if (val === undefined) return key;
    const str = Array.isArray(val) ? val.join(', ') : val;
    return vars ? interpolate(str, vars) : str;
  };
}

/**
 * The locale a value names, or undefined. It returns the entry of LOCALES, never the value it was
 * given: the result goes into file names and served pages, and a request's own text must not reach
 * them even after a check (CodeQL js/path-injection and js/reflected-xss #1913-#1916).
 */
export function knownLocale(val: unknown): Locale | undefined {
  return LOCALES.find((locale) => locale === val);
}

/** Detect best locale from Accept-Language header. */
export function detectLocale(acceptLang: string | undefined): Locale {
  if (!acceptLang) return DEFAULT_LOCALE;
  for (const entry of acceptLang.split(',')) {
    const [tag] = entry.trim().split(';');
    const locale = knownLocale(tag.trim().split('-')[0].toLowerCase());
    if (locale) return locale;
  }
  return DEFAULT_LOCALE;
}

/** Validate a locale string. */
export function toLocale(val: unknown): Locale {
  return knownLocale(val) ?? DEFAULT_LOCALE;
}

/** Extract locale from cookie header string (looks for aimeat-lang=xx). */
export function localeFromCookie(cookieHeader: string | undefined): Locale | undefined {
  if (!cookieHeader) return undefined;
  // Match any two-letter tag, then validate against LOCALES — a regex that spells the languages out
  // is one more place a fourth language has to be remembered, and the one most easily missed.
  const match = cookieHeader.match(/(?:^|;\s*)aimeat-lang=([a-z]{2})(?:;|$)/);
  return knownLocale(match?.[1]);
}

/**
 * Whether the browser lists a language at all, wherever in its order (q=0 is a refusal). A Finn whose
 * browser says "en-US,en;q=0.9,fi;q=0.8" is a Finnish visitor (Jouni, 2.11.2026).
 */
export function acceptLanguageLists(acceptLang: string | undefined, locale: Locale): boolean {
  return (acceptLang ?? '').split(',').some((entry) => {
    const [tag, ...params] = entry.trim().split(';');
    const refused = params.some((p) => /^\s*q\s*=\s*0(?:\.0*)?\s*$/i.test(p));
    return !refused && tag.trim().split('-')[0].toLowerCase() === locale;
  });
}

/**
 * The language a person picked on this device. aimeat-lang alone cannot say so: the SPA stores what it
 * detected on every load (public/js/i18n.js), so a pick carries the mark aimeat-lang-chosen=1 beside it.
 */
export function pickedLocale(cookieHeader: string | undefined): Locale | undefined {
  if (!cookieHeader || !/(?:^|;\s*)aimeat-lang-chosen=1(?:;|$)/.test(cookieHeader)) return undefined;
  return localeFromCookie(cookieHeader);
}

/** Resolve locale from request: ?lang= query > cookie > Accept-Language > default. */
export function resolveLocale(
  langParam: string | undefined,
  cookieHeader: string | undefined,
  acceptLang: string | undefined,
): Locale {
  if (langParam) return toLocale(langParam);
  const fromCookie = localeFromCookie(cookieHeader);
  if (fromCookie) return fromCookie;
  return detectLocale(acceptLang);
}

/**
 * The language of a page the node serves on a place's behalf (an app with its marks): ?lang, the
 * visitor's cookie, the node's own language (site.default_locale), then the browser's. The order the
 * served libraries read (sdk-libs/_core/lang.js), so the label the server draws and the pill the
 * page draws speak one language. Accept-Language alone drew "AI-generated" on a Finnish place beside
 * a Finnish pill (crew36 check, 2026-10-31).
 */
export function servedPageLocale(
  req: { query?: Record<string, unknown>; headers: { cookie?: string; 'accept-language'?: string } },
  nodeLocale: string | undefined,
): Locale {
  return knownLocale(req.query?.lang)
    ?? localeFromCookie(req.headers.cookie)
    ?? knownLocale((nodeLocale ?? '').trim())
    ?? detectLocale(req.headers['accept-language']);
}

/** Extract all keys under a prefix as a flat Record for client-side embedding.
 *  e.g. resolveFlat('fi', 'profile') → { 'profile.title': '...', 'profile.stats.agents': '...', ... }
 *  Falls back to DEFAULT_LOCALE for missing keys. */
export function resolveFlat(locale: Locale, prefix: string): Record<string, string> {
  const dict = translations.get(locale);
  const fallback = locale !== DEFAULT_LOCALE ? translations.get(DEFAULT_LOCALE) : undefined;
  const result: Record<string, string> = {};

  function navigateTo(d: Dict, pfx: string): Dict | undefined {
    const parts = pfx.split('.');
    let cur: string | string[] | Dict = d;
    for (const p of parts) {
      if (typeof cur !== 'object' || cur === null || Array.isArray(cur)) return undefined;
      cur = (cur as Dict)[p];
    }
    if (typeof cur === 'object' && cur !== null && !Array.isArray(cur)) return cur as Dict;
    return undefined;
  }

  function collect(obj: Dict, path: string, overwrite: boolean): void {
    for (const [k, v] of Object.entries(obj)) {
      const full = path ? `${path}.${k}` : k;
      if (typeof v === 'string') { if (overwrite || !(full in result)) result[full] = v; }
      else if (Array.isArray(v)) { if (overwrite || !(full in result)) result[full] = v.join(', '); }
      else if (typeof v === 'object' && v !== null) collect(v as Dict, full, overwrite);
    }
  }

  /** The flat top-level keys under the prefix ("explain.concept.goal.short" written as one key). */
  function collectFlat(d: Dict, overwrite: boolean): void {
    const lead = `${prefix}.`;
    for (const [k, v] of Object.entries(d)) {
      if (!k.startsWith(lead)) continue;
      if (typeof v === 'string') { if (overwrite || !(k in result)) result[k] = v; }
      else if (Array.isArray(v)) { if (overwrite || !(k in result)) result[k] = v.join(', '); }
      else if (typeof v === 'object' && v !== null) collect(v as Dict, k, overwrite);
    }
  }

  // Walk the primary locale: the nested object under the prefix, then its flat keys
  const sub = dict ? navigateTo(dict, prefix) : undefined;
  if (sub) collect(sub, prefix, true);
  if (dict) collectFlat(dict, true);

  // Fill in missing keys from fallback
  if (fallback) {
    const fbSub = navigateTo(fallback, prefix);
    if (fbSub) collect(fbSub, prefix, false);
    collectFlat(fallback, false);
  }

  return result;
}
