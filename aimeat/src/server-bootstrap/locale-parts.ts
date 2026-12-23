/**
 * @file locale-parts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two parts of a locale file that the SPA asks for (public/js/i18n.js):
 *   `/locales/<lang>.json?part=first` holds the strings a public page draws with, and `?part=rest`
 *   holds the strings of the signed-in work surfaces (Settings & Controls, admin, the home, the
 *   explanations behind the question marks). Together they are the whole file, and no key is in both.
 *   Why: a locale file is about 3.4 MB (about 900 kB compressed), and the SPA waited for English and
 *   the page's language before its first paint. A first visit on a phone network stayed white for 7
 *   to 15 seconds (Safari sweep, 2026-12-11). The first part is about a tenth of the file; the rest
 *   arrives after the page has drawn.
 *   A request without `part` is the whole file, served by express.static as before.
 * @structure LATER_SEGMENTS · FIRST_PAINT_NAMES · isLaterKey() · splitLocale() · localePartsHandler()
 * @version-history
 *   v1.0.2 -- 2026-12-23 -- `seeded` (the shipped packages, AI functions and basic agents) is in the later part.
 *   v1.0.1 -- 2026-12-11 -- localePartsHandler reads a file from the locale directory's own listing,
 *     and the request only names which one (CodeQL js/path-injection, alerts 1876 and 1877).
 *   v1.0.0 -- 2026-12-11 -- Initial.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger.js';

/**
 * The first key segments whose strings go to the later part: the signed-in work surfaces. A key's
 * segment is the text before its first dot, whether the file nests it or writes it dotted. A public
 * page that asks for one of these before the later part arrives still draws: i18n.js notes the miss
 * and draws the page again when the strings arrive.
 */
export const LATER_SEGMENTS: ReadonlySet<string> = new Set([
  'explain', 'admin', 'profile', 'dashboard', 'appcat', 'refusal', 'notiftext', 'home', 'pageStart',
  'organisms', 'dataout', 'accesspage', 'pkpage', 'dwpage', 'aipage', 'kyc', 'secretShares',
  'receivers', 'themes', 'companypage', 'inbox', 'calpage', 'walpage', 'appspage', 'pfpage',
  'contacts', 'agreements', 'extpage', 'exposure', 'capspage', 'emailpage', 'mcpGateway', 'knowledge',
  'seeded',
]);

/**
 * The place names inside the later segments stay in the first part: the front page's picture of the
 * menus (views/landing-v2-projector.js) draws the Settings & Controls and admin menu with them, and
 * without them it showed four English words that turned Finnish a moment later. About 120 keys, 5 kB.
 */
const FIRST_PAINT_NAMES: readonly RegExp[] = [
  /^profile\.tabs\.[^.]+$/, /\.tabLabel$/, /^admin\.tabs\.[^.]+$/, /^admin\.[^.]+\.title$/,
  /^dashboard\.nav[A-Z]\w*$/, /^dashboard\.[^.]+\.tab$/, /^profile\.generator\.openrouter\.title$/,
  /^dashboard\.(overview|config|portal|owners|agents|ghii|ssoTab|sharingGroupsTab|cors|email|push|chatInstances|boards|realtime|memoryAdmin|work|agentTasksTab|actions|packagesTab|extensionsTab|cortexTab|csmManagement|msmManagement|promptsTab|stats|usage|economy|metrics|maintenance|database|scheduler|hooks|consul|federation|genesis|directory|designLab|themes)$/,
];

/** Whether a dotted key waits for the later part. */
export function isLaterKey(key: string): boolean {
  return LATER_SEGMENTS.has(key.split('.')[0]) && !FIRST_PAINT_NAMES.some((re) => re.test(key));
}

/**
 * The file flattened to dotted keys (the file nests some keys and writes others dotted; the SPA reads
 * both the same way) and split by isLaterKey, each half as JSON text.
 */
export function splitLocale(file: Record<string, unknown>): { first: string; rest: string } {
  const first: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  const walk = (node: Record<string, unknown>, prefix: string): void => {
    for (const [k, value] of Object.entries(node)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (value && typeof value === 'object' && !Array.isArray(value)) walk(value as Record<string, unknown>, key);
      else (isLaterKey(key) ? rest : first)[key] = value;
    }
  };
  walk(file, '');
  return { first: JSON.stringify(first), rest: JSON.stringify(rest) };
}

interface Parts { mtimeMs: number; size: number; first: string; rest: string }
// process-local: nothing breaks; each process computes the same parts from the same file on disk.
const cache = new Map<string, Parts>();

/** A locale file name: a language tag and .json, nothing that could leave the directory. */
const LOCALE_FILE = /^[a-z]{2}(?:-[A-Za-z]{2,4})?\.json$/;

/**
 * GET /locales/<lang>.json?part=first|rest. Any other request passes to express.static. The parts
 * are computed once per file version (its mtime and size) and kept in memory; the ETag names the
 * version and the part, so a page view costs a 304 while the file is unchanged, as the whole file does.
 */
export function localePartsHandler(localeDir: string) {
  // The locale files are listed once, when the handler is made: a request only picks one of them
  // by name, and the path read is always the listed one, never one built from the request
  // (CodeQL js/path-injection). A file added later is served whole by express.static until restart.
  let files: ReadonlyMap<string, string> | undefined;
  const listed = (): ReadonlyMap<string, string> => {
    if (!files) {
      let names: string[] = [];
      try { names = readdirSync(localeDir); } catch (err) {
        // The list stays empty: every request passes on to express.static, which answers it.
        logger.warn('locale directory not listed; locale parts are not served', { dir: localeDir, error: String(err) });
      }
      files = new Map(names.filter((n) => LOCALE_FILE.test(n)).map((n) => [n, join(localeDir, n)]));
    }
    return files;
  };
  return (req: Request, res: Response, next: NextFunction): void => {
    const part = req.query.part;
    if (part !== 'first' && part !== 'rest') { next(); return; }
    const path = listed().get(req.path.replace(/^\//, ''));
    if (!path) { next(); return; }
    let stat;
    try { stat = statSync(path); } catch { next(); return; }
    let parts = cache.get(path);
    if (!parts || parts.mtimeMs !== stat.mtimeMs || parts.size !== stat.size) {
      let file: Record<string, unknown>;
      try { file = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>; } catch { next(); return; }
      parts = { mtimeMs: stat.mtimeMs, size: stat.size, ...splitLocale(file) };
      cache.set(path, parts);
    }
    res.set('Cache-Control', 'no-cache');
    res.set('ETag', `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}-${part}"`);
    res.type('application/json; charset=utf-8');
    res.send(part === 'first' ? parts.first : parts.rest);
  };
}
