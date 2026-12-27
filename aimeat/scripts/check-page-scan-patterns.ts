/**
 * @file scripts/check-page-scan-patterns.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description No regular expression on the publish and serve code paths of an app scans a published
 *   page in a time that grows faster than the page. A publisher writes the bytes (up to 5 MB), the
 *   publish lint, the hints and the serve path read them on the event loop, and a pattern that tries
 *   every start and runs to the end of the page from each one holds every request on the node while it
 *   works: 16 s to 48 s on 1 MB was measured for each such pattern in security review portion 23 (C1),
 *   which moved the readers onto the linear scanners in utils/html-tag-scan.ts (`metaTags`,
 *   `metaContentOf`, `tagAttributes`, `tagSpans`) and utils/html-blocks.ts (`elementBodies`,
 *   `scriptElements`, `withoutComments`, `withoutBlockComments`). This check keeps them there.
 *
 *   WHAT IT REFUSES, in a regular expression literal and in a pattern built with `RegExp(...)` from text
 *   in the code (a part known only at run time counts as one letter, and as a tag name after a `<`):
 *     1. `after-tag`: once the pattern has named a tag of TAG_OPENERS, a quantifier with no upper bound
 *        (`*`, `+`, `{n,}`) on a class that runs past a tag boundary: a negated class (`[^>]*`,
 *        `[^}]*`, `[^"']*`), `.`, or a class holding a pair such as `[\s\S]`. A whitespace class
 *        (`\s*`), a run of named characters (`[a-z]+`) and a negated class that leaves out `<`
 *        (`[^"<>]*`) are not counted: each stops at the next other character or at the next tag, so
 *        the runs from two openers never overlap; a second unbounded class after one is counted on
 *        its own.
 *     2. `lazy-close`: a lazy run that can cross anything (`[\s\S]*?`, `[^]*?`, `.*?`, `[\w\W]*?`)
 *        with something after it, such as `<!--[\s\S]*?-->`: from every opener with no closer, it
 *        runs to the end of the text.
 *     3. `quoted-run`: in a pattern with the `g` flag that is not anchored (`^` without `m`, or `y`),
 *        an open atom, a group repeated without an upper bound whose alternation has an escape branch
 *        (`\\.`), and a close atom: `"(?:[^"\\\n]|\\.)*"`, `\((?:\\.|[^\\)])*\)`. From every open
 *        whose run never closes it reads to the end of the run, so a text of open-backslash pairs costs
 *        the square of its size: services/app/hand-rolled.ts blanked the string literals of every
 *        published script that way until portion 24 (F-943ecf5717). Read such runs with
 *        utils/quoted-runs.ts (`blankQuotedRuns`, `quotedRunReader`) instead.
 *   A pattern that needs one of these and reads a bounded input (the first 4 kB or 8 kB of a page)
 *   is listed in security/page-scan-patterns-baseline.json with the reason; the list only shrinks,
 *   and an entry no pattern matches any more fails until it is deleted.
 *
 *   FILES READ (the publish and serve code paths of an app, and what they import to read the bytes):
 *     src/services/app/**  (the publish lint and hints, services/app/serve-marks*.ts, served-protection.ts)
 *     src/routes/apps/read.ts, src/routes/subdomains.ts, src/routes/subdomain-app-html.ts,
 *     src/routes/subdomain-app-gate.ts, src/routes/subdomain-origin-docs.ts, src/routes/subdomain-webmcp.ts
 *     src/utils/html-tag-scan.ts, src/utils/html-blocks.ts, src/utils/html-inject.ts,
 *     src/utils/app-agent-discovery.ts, src/utils/app-protect.ts, src/utils/app-mobile-lint.ts,
 *     src/utils/scope-coverage.ts, src/services/subdomain/protected-resource.ts,
 *     src/services/ai/provenance-marks.ts, src/services/node-docs/markdown-negotiation.ts,
 *     src/services/internet-opening/opening-mark.ts, src/utils/quoted-runs.ts,
 *     src/utils/app-frame-assets.ts, src/utils/app-head-meta.ts, src/utils/app-obfuscate.ts,
 *     src/utils/html-document-element.ts, src/utils/markdown-lite.ts, src/utils/page-body.ts,
 *     src/services/ai/internal/disclosure-author.ts
 *
 *   WHAT IT DOES NOT READ: a pattern's input size, which the baseline reason states.
 * @usage cd aimeat && pnpm check:page-scan-patterns
 * @version-history
 *   v1.2.1 -- 2026-12-27 -- SCAN_DIRS names the folders that hold files which were in services/app.
 *   v1.2.0 -- 2026-12-26 -- `<link`, `<head`, `<html` and `<body` open the first shape too, a pattern
 *     built with `RegExp(...)` is read, and seven more files are listed: the head pass, the frame
 *     support script and the legal page had these shapes and nothing reported them (security review
 *     portion 77, F-10e2b93e44, F-aeec5abd20, F-461886feef).
 *   v1.1.0 -- 2026-12-17 -- The third shape, `quoted-run`, which the first two did not see in the
 *     hand-rolled hint (security review portion 24, F-943ecf5717); shapesOf takes the flags.
 *   v1.0.0 -- 2026-12-17 -- Initial (security review portion 24, decision f of portion 23).
 */
import ts from 'typescript';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type Shape = 'after-tag' | 'lazy-close' | 'quoted-run';
export interface Finding { file: string; line: number; shape: Shape; pattern: string }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = path.join(ROOT, 'security', 'page-scan-patterns-baseline.json');

/** The directories read whole, and the single files read beside them. Paths from aimeat/. */
export const SCAN_DIRS = [
  'src/services/app', 'src/services/app-access', 'src/services/app-address', 'src/services/app-audit', 'src/services/app-members',
  'src/services/app-model', 'src/services/app-msc-roles', 'src/services/app-record', 'src/services/app-rights',
];
export const SCAN_FILES = [
  'src/routes/apps/read.ts', 'src/routes/subdomains.ts', 'src/routes/subdomain-app-html.ts',
  'src/routes/subdomain-app-gate.ts', 'src/routes/subdomain-origin-docs.ts', 'src/routes/subdomain-webmcp.ts',
  'src/utils/html-tag-scan.ts', 'src/utils/html-blocks.ts', 'src/utils/html-inject.ts',
  'src/utils/app-agent-discovery.ts', 'src/utils/app-protect.ts', 'src/utils/app-mobile-lint.ts',
  'src/utils/scope-coverage.ts', 'src/services/subdomain/protected-resource.ts',
  'src/services/ai/provenance-marks.ts', 'src/services/node-docs/markdown-negotiation.ts',
  'src/services/internet-opening/opening-mark.ts', 'src/utils/quoted-runs.ts',
  'src/utils/app-frame-assets.ts', 'src/utils/app-head-meta.ts', 'src/utils/app-obfuscate.ts',
  'src/utils/html-document-element.ts', 'src/utils/markdown-lite.ts', 'src/utils/page-body.ts',
  'src/services/ai/internal/disclosure-author.ts',
];

/** The tags that open the first shape: a pattern that names one is tried again at each of them. */
const TAG_OPENERS = ['<meta', '<script', '<link', '<head', '<html', '<body'];

/** One atom of a pattern's source and the quantifier after it. */
interface Atom { text: string; kind: 'class' | 'dot' | 'escape' | 'char' | 'group-open' | 'group-close' | 'alt'; quant: string; at: number }

/** The source of a pattern as atoms. Enough of the syntax for the two shapes; not a full parser. */
export function atomsOf(source: string): Atom[] {
  const out: Atom[] = [];
  let i = 0;
  while (i < source.length) {
    const at = i;
    let text: string;
    let kind: Atom['kind'];
    const c = source[i];
    if (c === '\\') { text = source.slice(i, i + 2); i += 2; kind = 'escape'; }
    else if (c === '[') {
      let j = i + 1;
      if (source[j] === '^') j++;
      // In JavaScript `[]` and `[^]` close at once: a `]` right after the opener ends the class.
      while (j < source.length && source[j] !== ']') j += source[j] === '\\' ? 2 : 1;
      text = source.slice(i, j + 1); i = j + 1; kind = 'class';
    } else if (c === '(') {
      const m = /^\((\?(?:[:=!]|<[=!]|<[A-Za-z_][\w]*>))?/.exec(source.slice(i));
      text = m ? m[0] : '('; i += text.length; kind = 'group-open';
    } else if (c === ')') { text = ')'; i++; kind = 'group-close'; }
    else if (c === '|') { text = '|'; i++; kind = 'alt'; }
    else if (c === '.') { text = '.'; i++; kind = 'dot'; }
    else { text = c; i++; kind = 'char'; }
    const q = /^(?:[*+?]|\{\d+(?:,\d*)?\})\??/.exec(source.slice(i));
    const quant = q ? q[0] : '';
    i += quant.length;
    out.push({ text, kind, quant, at });
  }
  return out;
}

/** True for `*`, `+` and `{n,}`, lazy or not. */
const unbounded = (q: string): boolean => /^(?:[*+]|\{\d+,\})/.test(q);
const lazy = (q: string): boolean => q.endsWith('?') && unbounded(q.slice(0, -1));

/** A class that matches a tag boundary and past it: a negated class, `.`, or a pair such as [\s\S]. */
function crossesTags(a: Atom): boolean {
  if (a.kind === 'dot') return true;
  if (a.kind === 'escape') return /^\\[SWD]$/.test(a.text);
  if (a.kind !== 'class') return false;
  // A negated class that leaves out `<` stops at the next tag, so each run ends where the next opener starts.
  if (a.text.startsWith('[^')) return !a.text.includes('<');
  return /\\s.*\\S|\\S.*\\s|\\w.*\\W|\\W.*\\w|\\d.*\\D|\\D.*\\d/.test(a.text);
}

/** A run that matches any character: `[\s\S]`, `[^]`, `.` (with or without the s flag), `[\w\W]`. */
function anyChar(a: Atom): boolean {
  if (a.kind === 'dot') return true;
  if (a.kind !== 'class') return false;
  return a.text === '[^]' || /^\[(?:\\s\\S|\\S\\s|\\w\\W|\\W\\w|\\d\\D|\\D\\d)\]$/.test(a.text);
}

/** A single atom a backslash escape can take after it: `.`, a class or an escape, unquantified. */
const escapeTarget = (a: Atom | undefined): boolean => !!a && !a.quant && (a.kind === 'dot' || a.kind === 'class' || a.kind === 'escape');
/** An atom that a run opens or closes with: a character, an escape or a class, unquantified. */
const quoteAtom = (a: Atom | undefined): boolean => !!a && !a.quant && (a.kind === 'char' || a.kind === 'escape' || a.kind === 'class');

/**
 * `quoted-run`: an open atom, a group repeated without an upper bound whose alternation has a branch
 * that is a backslash and one atom (`\\.`), and a close atom, as in `"(?:[^"\\]|\\.)*"`. Only in a
 * pattern that is tried from every start: the `g` flag, and not anchored (`^` without `m`, or `y`).
 */
function hasQuotedRun(atoms: Atom[], source: string, flags: string): boolean {
  if (!flags.includes('g') || flags.includes('y') || (source.startsWith('^') && !flags.includes('m'))) return false;
  for (let g = 1; g < atoms.length; g++) {
    if (atoms[g]!.kind !== 'group-open' || !quoteAtom(atoms[g - 1])) continue;
    // The matching close, and the branches at depth one between.
    let depth = 0;
    let close = -1;
    const branches: Atom[][] = [[]];
    for (let k = g + 1; k < atoms.length; k++) {
      const a = atoms[k]!;
      if (a.kind === 'group-close' && depth === 0) { close = k; break; }
      if (a.kind === 'group-open') depth++;
      if (a.kind === 'group-close') depth--;
      if (a.kind === 'alt' && depth === 0) { branches.push([]); continue; }
      branches[branches.length - 1]!.push(a);
    }
    if (close < 0 || !unbounded(atoms[close]!.quant) || !quoteAtom(atoms[close + 1])) continue;
    const escapeBranch = branches.some(b => b.length === 2 && b[0]!.text === '\\\\' && !b[0]!.quant && escapeTarget(b[1]));
    if (escapeBranch && branches.length > 1) return true;
  }
  return false;
}

/** The shapes one pattern source has, with its flags (`quoted-run` needs them). */
export function shapesOf(source: string, flags = ''): Shape[] {
  const atoms = atomsOf(source);
  const shapes: Shape[] = [];
  const lower = source.toLowerCase();
  const tagAt = Math.min(...TAG_OPENERS.map(t => lower.indexOf(t)).filter(n => n >= 0).concat([Infinity]));
  if (Number.isFinite(tagAt) && atoms.some(a => a.at > tagAt && unbounded(a.quant) && crossesTags(a))) shapes.push('after-tag');
  // Something to reach after the lazy run: a character, an escape or a class; `$` alone is the end.
  const reaches = (b: Atom): boolean => (b.kind === 'char' && b.text !== '$') || b.kind === 'escape' || b.kind === 'class';
  const closing = atoms.findIndex((a, k) => lazy(a.quant) && anyChar(a) && atoms.slice(k + 1).some(reaches));
  if (closing >= 0) shapes.push('lazy-close');
  if (hasQuotedRun(atoms, source, flags)) shapes.push('quoted-run');
  return shapes;
}

/**
 * The pattern a string expression gives to `RegExp(...)`: a string, a template (`String.raw` too) or a
 * sum of them. A part known only at run time counts as `x`, and as a tag name right after a `<`.
 */
function patternText(n: ts.Expression): string {
  const runTime = (before: string): string => before + (before.endsWith('<') ? 'meta' : 'x');
  if (ts.isStringLiteralLike(n)) return n.text;
  if (ts.isParenthesizedExpression(n)) return patternText(n.expression);
  if (ts.isTaggedTemplateExpression(n) && n.tag.getText() === 'String.raw') {
    // The text between the backticks as written, with each `${...}` replaced below.
    if (ts.isNoSubstitutionTemplateLiteral(n.template)) return n.template.getText().slice(1, -1);
    return n.template.templateSpans.reduce(
      (s, p) => runTime(s) + p.literal.getText().slice(1).replace(/(?:`|\$\{)$/, ''), n.template.head.getText().slice(1, -2));
  }
  if (ts.isTemplateExpression(n)) return n.templateSpans.reduce((s, p) => runTime(s) + p.literal.text, n.head.text);
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = patternText(n.left);
    const right = patternText(n.right);
    return right === 'x' ? runTime(left) : left + right;
  }
  return 'x';
}

/** Every refused regular expression in one file: a literal, or one that `RegExp(...)` builds from text in the code. */
export function patternFindings(file: string, text: string): Finding[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const out: Finding[] = [];
  const visit = (n: ts.Node): void => {
    if ((ts.isNewExpression(n) || ts.isCallExpression(n)) && n.expression.getText(sf) === 'RegExp' && n.arguments?.[0]) {
      const [source, flags] = n.arguments;
      for (const shape of shapesOf(patternText(source), flags ? patternText(flags) : '')) {
        out.push({ file, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, shape, pattern: n.getText(sf) });
      }
    }
    if (n.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      const literal = n.getText(sf);
      const slash = literal.lastIndexOf('/');
      const source = literal.slice(1, slash);
      for (const shape of shapesOf(source, literal.slice(slash + 1))) {
        out.push({ file, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, shape, pattern: literal });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** The files this check reads, as paths from aimeat/ with forward slashes. */
export function scannedFiles(root = ROOT): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      if (/\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  for (const d of SCAN_DIRS) walk(path.join(root, d));
  for (const f of SCAN_FILES) if (existsSync(path.join(root, f))) out.push(f);
  return [...new Set(out)].sort();
}

/** The baseline key of a finding: the file, the shape and the pattern as written. */
export const baselineKey = (f: Pick<Finding, 'file' | 'shape' | 'pattern'>): string => `${f.file} ${f.shape} ${f.pattern}`;

/** Findings the baseline does not name, and baseline entries no finding uses any more. */
export function compareWithBaseline(findings: Finding[], baseline: Record<string, string>): { fresh: Finding[]; stale: string[] } {
  const keys = new Set(findings.map(baselineKey));
  return { fresh: findings.filter(f => !(baselineKey(f) in baseline)), stale: Object.keys(baseline).filter(k => !keys.has(k)) };
}

/** The baseline file's entries (its `_header` left out). */
export function readBaseline(file = BASELINE): Record<string, string> {
  const raw = JSON.parse(readFileSync(file, 'utf8')) as { entries?: Record<string, string> };
  return raw.entries ?? {};
}

/** Every finding in the tree. */
export function treeFindings(root = ROOT): Finding[] {
  return scannedFiles(root).flatMap(f => patternFindings(f, readFileSync(path.join(root, f), 'utf8')));
}

function main(): void {
  const files = scannedFiles();
  const findings = treeFindings();
  const baseline = readBaseline();
  const { fresh, stale } = compareWithBaseline(findings, baseline);
  if (!fresh.length && !stale.length) {
    console.log(`\n  ✓ no superlinear page-scan pattern on the app publish and serve code paths (${files.length} files, ${Object.keys(baseline).length} bounded patterns in the baseline)\n`);
    return;
  }
  if (fresh.length) {
    console.error('\n  A regular expression on the app publish or serve code path can scan a page in a time that grows faster than the page\n');
    for (const f of fresh) console.error(`    ${f.file}:${f.line}  ${f.shape}  ${f.pattern.slice(0, 140)}`);
    console.error(`\n  ✖ ${fresh.length} finding(s). Read the tag or the block with the linear scanners instead:`);
    console.error('    utils/html-tag-scan.ts metaTags / metaContentOf / tagAttributes / tagSpans,');
    console.error('    utils/html-blocks.ts elementBodies / scriptElements / withoutComments / withoutBlockComments,');
    console.error('    utils/quoted-runs.ts blankQuotedRuns / quotedRunReader for a quoted run with escapes,');
    console.error('    or bound the run ({0,120}). A pattern that reads only a small head of the page goes into');
    console.error('    security/page-scan-patterns-baseline.json with the size it reads.\n');
  }
  if (stale.length) {
    console.error('  The baseline names a pattern that is no longer there; delete the entry:');
    for (const k of stale) console.error(`    ${k}`);
  }
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
