/**
 * @file test/unit/safari-floor.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The browser code the node serves runs on Safari 15.4 and later. Two kinds of language
 *   and API use broke an older Safari while Chromium was fine (found 2026-12-02):
 *   - a regular expression with lookbehind (`(?<=` or `(?<!`, Safari 16.4). As a literal it is a
 *     syntax error when the module is parsed, so every module that imports it fails to load: the home
 *     page reached one through morning-digest.js → agent-draft.js → agent-draft-known.js and showed a
 *     white page. Built with `new RegExp` it throws when the code runs;
 *   - `URL.canParse` (Safari 17) and `URL.parse` (Safari 18). The session fetch of a signed-in-only
 *     node called it on every signed-in request, so every one of them threw.
 *   The other entries are APIs newer than the floor that the served code does not use today; the
 *   list keeps them out. A use guarded on the same line with `typeof` is allowed.
 *
 *   FIRST FAIL: against main c2b0d4140 the test names agent-draft-known.js (six lookbehinds) and
 *   seven URL.canParse calls.
 * @usage cd aimeat && pnpm exec vitest run test/unit/safari-floor.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-02 — Initial.
 *   v1.1.0 — 2026-12-11 — A text colour made with color-mix() (Safari 16.2) sits in an @supports block
 *     after a plain colour. FIRST FAIL: against main 3073a5e30 it names menu-find.css:123 (the admin
 *     menu find's section rows, which showed no words on Safari 15.6) and landing-showroom.css:145.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..', '..');
/** Served browser code: the SPA, the cortex packs and the SDK lib sources (dist is built from them). */
const DIRS = ['public', 'src/static'];
/** Vendored libraries and built bundles are not written here. */
const SKIP_DIR = /^(lib|node_modules|vendor|dist|bundle)$/;

/** What Safari 15.4 lacks, with the version that added it. */
const NEWER: Array<[string, RegExp]> = [
  ['regex lookbehind (16.4)', /\(\?<[=!]/],
  ['URL.canParse (17)', /\bURL\.canParse\b/],
  ['URL.parse (18)', /\bURL\.parse\(/],
  ['toSorted/toReversed/toSpliced (16)', /\.(toSorted|toReversed|toSpliced)\(/],
  ['Object.groupBy/Map.groupBy (17.4)', /\b(Object|Map)\.groupBy\(/],
  ['Promise.withResolvers (17.4)', /\bPromise\.withResolvers\b/],
  ['Promise.try (18.2)', /\bPromise\.try\(/],
  ['Array.fromAsync (16.4)', /\bArray\.fromAsync\b/],
  ['Set methods (17)', /\.(symmetricDifference|isSubsetOf|isSupersetOf|isDisjointFrom)\(/],
  ['iterator helpers (18.4)', /\.(keys|values|entries)\(\)\.(map|filter|take|drop|toArray|flatMap|reduce|some|every|find|forEach)\(/],
  ['import attributes (17.2)', /\bwith\s*\{\s*type\s*:/],
  ['RegExp.escape (none)', /\bRegExp\.escape\b/],
];

function files(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIR.test(e.name)) files(p, out); }
    else if (/\.(js|mjs|html)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** A line of code, not a comment line (a header or JSDoc may name an API it avoids). */
const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line);

describe('served browser code runs on Safari 15.4', () => {
  it('uses nothing newer than Safari 15.4 unguarded', () => {
    const found: string[] = [];
    for (const dir of DIRS) {
      for (const file of files(join(ROOT, dir))) {
        readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
          if (isComment(line)) return;
          for (const [what, re] of NEWER) {
            if (!re.test(line)) continue;
            if (/\btypeof\b/.test(line)) continue;
            found.push(`${relative(ROOT, file).replace(/\\/g, '/')}:${i + 1} ${what}`);
          }
        });
      }
    }
    expect(found).toEqual([]);
  });

  // A text colour made with color-mix() (Safari 16.2). With var() inside, Safari 15 accepts the
  // declaration and drops it only when the colour is computed, so no earlier fallback line wins: the
  // text inherits whatever colour is around it. The admin menu find's section rows went dark on the
  // dark menu and showed no words (Safari 15.6, 2026-12-11). Such a colour sits in an
  // `@supports (color: color-mix(...))` block, after a plain colour outside it.
  it('gives every text colour made with color-mix() a plain colour for Safari before 16.2', () => {
    const found: string[] = [];
    const cssFiles = (dir: string, out: string[] = []): string[] => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) { if (!SKIP_DIR.test(e.name)) cssFiles(p, out); }
        else if (e.name.endsWith('.css')) out.push(p);
      }
      return out;
    };
    for (const file of cssFiles(join(ROOT, 'public'))) {
      const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
      const blocks: boolean[] = [];   // per open brace: is it an @supports block that names color-mix
      let prelude = '';
      for (let i = 0; i < css.length; i++) {
        const ch = css[i];
        if (ch === '{') { blocks.push(/@supports[^{]*color-mix/.test(prelude)); prelude = ''; continue; }
        if (ch === '}') { blocks.pop(); prelude = ''; continue; }
        if (ch === ';') { prelude = ''; continue; }
        prelude += ch;
        const m = /(?:^|[\s;{])color\s*:\s*[^;{}]*color-mix\($/.exec(prelude);
        if (m && !blocks.includes(true)) {
          found.push(`${relative(ROOT, file).replace(/\\/g, '/')}:${css.slice(0, i).split('\n').length}`);
        }
      }
    }
    expect(found).toEqual([]);
  });
});
