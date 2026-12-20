/**
 * @file scripts/check-docs-a11y.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The repository's Markdown read for two accessibility faults a screen-reader user meets on
 *   GitHub: an image with no text alternative (`![](x)` or `<img>` without `alt`), and a heading that
 *   skips a level (a `###` straight after a `#`), which breaks the outline a reader jumps by.
 *
 *   WHY IT EXISTS. ACCESSIBILITY.md (2026-12-20) named the documentation as having no accessibility
 *   check. Code blocks are left out, because a heading or an image inside a fence is an example.
 *
 *   A RATCHET. Today's findings are in security/docs-a11y-baseline.json, one entry per finding with
 *   the placeholder reason "DEBT". The check fails on a finding the baseline does not hold, and on a
 *   baseline entry that is no longer found, so a fix removes its entry in the same change and the
 *   list only shrinks. --seed writes the baseline again: re-seeding forgives the whole list, so it is
 *   a decision for the developer, never maintenance.
 * @structure markdownFiles · findings(file) · findingsIn(file, text) · main (check | --seed | --list)
 * @usage
 *   pnpm check:docs-a11y            # the gate (check:fast, CI)
 *   pnpm check:docs-a11y --list     # every finding, baseline or not
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (accessibility plan, item 3.3).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const AIMEAT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = resolve(AIMEAT, '..');
const BASELINE = join(AIMEAT, 'security', 'docs-a11y-baseline.json');

/** The tracked Markdown files people read on GitHub: docs/ and the repository root. */
function markdownFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '--', '*.md', 'docs/*.md', 'docs/**/*.md'], { cwd: ROOT, encoding: 'utf8' });
  return [...new Set(out.split('\n').map((l) => l.trim()).filter((f) => f && (!f.includes('/') || f.startsWith('docs/'))))].sort();
}

/** The findings of one file, each as a stable key: file, kind and what it is about (not a line number). */
function findings(file: string): string[] {
  return findingsIn(file, readFileSync(join(ROOT, file), 'utf8'));
}

/** The findings in Markdown `text`, named after `file` (exported for the unit test). */
export function findingsIn(file: string, source: string): string[] {
  const text = source.replace(/\r\n/g, '\n');
  const out: string[] = [];
  let inFence = false;
  let lastLevel = 0;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      const level = h[1].length;
      if (lastLevel && level > lastLevel + 1) out.push(`${file} | heading skips from h${lastLevel} to h${level} | ${h[2].slice(0, 80)}`);
      lastLevel = level;
    }
    // Inline code is an example too: `<img>` written in a sentence is not an image.
    const prose = line.replace(/`[^`]*`/g, '');
    for (const m of prose.matchAll(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g)) {
      if (!m[1].trim()) out.push(`${file} | image without alt text | ${m[2].slice(0, 120)}`);
    }
    for (const m of prose.matchAll(/<img\b[^>]*>/gi)) {
      const alt = /\balt\s*=\s*("([^"]*)"|'([^']*)')/i.exec(m[0]);
      if (!alt) {
        const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(m[0]);
        out.push(`${file} | image without alt text | ${(src ? src[1] : m[0]).slice(0, 120)}`);
      }
    }
  }
  return out;
}

function main(): void {
  const all = markdownFiles().flatMap(findings);
  if (process.argv.includes('--list')) { for (const f of all) console.log(f); console.log(`${all.length} finding(s)`); return; }
  if (process.argv.includes('--seed')) {
    const entries = Object.fromEntries(all.map((k) => [k, 'DEBT: found when the check was written, 2026-12-20']));
    writeFileSync(BASELINE, JSON.stringify({ about: 'Findings of pnpm check:docs-a11y that predate the check. The list only shrinks: a fix removes its entry. "DEBT" means nobody has fixed it yet.', entries }, null, 2) + '\n');
    console.log(`seeded ${all.length} finding(s) into ${BASELINE}`);
    return;
  }
  const base: Record<string, string> = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')).entries ?? {} : {};
  const now = new Set(all);
  const added = all.filter((k) => !(k in base));
  const gone = Object.keys(base).filter((k) => !now.has(k));
  if (!added.length && !gone.length) {
    console.log(`✓ docs a11y: ${all.length} finding(s), all in the baseline (it only shrinks)`);
    return;
  }
  console.log(`✗ docs a11y: ${added.length} new finding(s), ${gone.length} baseline entr(ies) no longer found`);
  for (const k of added) console.log(`  new: ${k}`);
  for (const k of gone) console.log(`  fixed, remove from security/docs-a11y-baseline.json: ${k}`);
  console.log('  An image needs alt text that says what it shows; a heading goes one level down at a time.');
  process.exit(1);
}

// Run as a script, not when the unit test imports findingsIn.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
