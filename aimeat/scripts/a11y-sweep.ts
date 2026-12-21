/**
 * @file scripts/a11y-sweep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Open every page of a node in Chromium and list its accessibility barriers: what axe-core
 *   finds against the WCAG 2.2 A and AA rules, and four things axe does not check that this project
 *   measured by hand on 2026-12-20 (ACCESSIBILITY.md): the first Tab stop is the skip link, the page
 *   has one main region and one level-1 heading, and the page says its language. Writes one HTML
 *   report and a JSON summary.
 *
 *   WHY IT EXISTS. Until 2026-12-20 a machine checked contrast only (pnpm check:atelier, pnpm
 *   check:theme). A sign-in box that left the keyboard on the page behind it, and pages without a
 *   main region, were found by a person reading the pages one by one.
 *
 *   WHAT IT CANNOT SEE. Whether a page makes sense when heard through a screen reader, whether the
 *   focus order follows the reading order, and what a dialog does once open: those are a person's
 *   test (ACCESSIBILITY.md, Known limitations). axe reports what it cannot decide as "incomplete";
 *   the report counts them and does not judge them.
 *
 *   PAGES. The same pages as pnpm safari:sweep, from scripts/lib/sweep-pages.ts: the node's sitemap
 *   and the public views it leaves out, and with --signed-in every Settings & Controls, admin and
 *   home page. It only opens pages: it presses nothing.
 * @structure args · checks (axeScan, pageChecks) · visit · report · main
 * @usage
 *   cd aimeat && pnpm a11y:sweep --sandbox --signed-in     # the sandbox node, its first owner
 *   pnpm a11y:sweep --base https://aimeat.io               # public pages of a node
 *   A11Y_SWEEP_USER=... A11Y_SWEEP_PASSWORD=... pnpm a11y:sweep --base <url> --signed-in
 *   Options: --only <text> --out <dir> --fail-on critical|serious|moderate|minor
 *     --except v1/docs,v1/x            pages reported but not counted by --fail-on: a known limitation
 *                                      named in ACCESSIBILITY.md, such as Swagger UI's own markup
 *     --pages index.html,server.html   visit exactly these paths under --base, signed out
 *   Git Bash turns an argument that starts with / into a Windows path: --only profile, not /v1/profile.
 *   Exit 1 when --fail-on is given and a page has a violation of that impact or worse, or misses one
 *   of the four page checks. The report is <out>/index.html. Under GitHub Actions each failing page is
 *   also an error annotation titled "Accessibility <path>", which the nightly's issue job copies.
 * @version-history
 *   v1.1.0 — 2026-12-21 — --except, the four page checks counted by --fail-on, and an annotation per
 *     failing page under GitHub Actions, for the nightly run (wish-the-accessibility-sweep-runs-in-the-nightly-ci).
 *   v1.0.1 — 2026-12-20 — The wordmark's AT is left out of the check: WCAG 1.4.3 asks no contrast of text that is part of a logo.
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { chromium, type BrowserContext } from 'playwright-core';
import { AxeBuilder } from '@axe-core/playwright';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageList, sweepAddresses, trackRequests, closeAfterRenewal, settle, signInContext } from './lib/sweep-pages.js';

const AIMEAT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function arg(name: string, fallback = ''): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

const sandbox = flag('sandbox') ? JSON.parse(readFileSync(join(AIMEAT, '.sandbox.json'), 'utf8')) : null;
// With --sandbox the browser opens aimeat.localhost and Node reads the sitemap at localhost (sweepAddresses).
const { base: BASE, fetchBase: FETCH_BASE } = sweepAddresses(arg('base'), sandbox);
const SIGNED_IN = flag('signed-in');
const ONLY = arg('only');
const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const OUT = resolve(arg('out') || join(AIMEAT, 'test-results', 'a11y-sweep', STAMP));
const IMPACTS = ['minor', 'moderate', 'serious', 'critical'] as const;
type Impact = typeof IMPACTS[number];
const FAIL_ON = arg('fail-on') as Impact | '';
if (FAIL_ON && !IMPACTS.includes(FAIL_ON)) throw new Error(`--fail-on takes ${IMPACTS.join(', ')}`);
/** Paths --fail-on leaves out (no leading slash on the command line; Git Bash rewrites one). */
const EXCEPT = new Set(arg('except').split(',').filter(Boolean).map((p) => (p.startsWith('/') ? p : `/${p}`)));
/** The axe rule sets of the target this project states (ACCESSIBILITY.md: WCAG 2.2 AA). */
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const VIEWPORT = { width: 1280, height: 900 };

function credentials(): { user: string; password: string } {
  if (sandbox) return { user: sandbox.owners[0].name, password: sandbox.owners[0].password };
  const user = process.env.A11Y_SWEEP_USER ?? '';
  const password = process.env.A11Y_SWEEP_PASSWORD ?? '';
  if (!user || !password) throw new Error('--signed-in needs A11Y_SWEEP_USER and A11Y_SWEEP_PASSWORD, or --sandbox');
  return { user, password };
}

// ── Checks ───────────────────────────────────────────────────────────────────────────────────

/** `why`: axe's own words for the first elements, with the measured numbers (a contrast ratio and its colours). */
interface Violation { id: string; impact: Impact; help: string; helpUrl: string; nodes: number; targets: string[]; why: string[] }
interface PageFacts { lang: string; mains: number; h1s: number; firstTab: string; skipFirst: boolean; title: string }
interface Result { path: string; signedIn: boolean; status: number; violations: Violation[]; incomplete: number; facts: PageFacts | null; error: string }

/** The four things axe does not check here, measured on the page as a keyboard user meets it. */
async function pageChecks(page: import('playwright-core').Page): Promise<PageFacts> {
  const base = await page.evaluate(() => ({
    lang: document.documentElement.lang,
    mains: document.querySelectorAll('main, [role="main"]').length,
    h1s: [...document.querySelectorAll('h1')].filter(h => h.getClientRects().length > 0 || h.classList.contains('visually-hidden')).length,
    title: document.title,
  }));
  // The first Tab stop is read from the document order, not by pressing Tab: Chrome starts Tab from
  // the element that last had the focus, even after blur(), and a view that focused a field while it
  // loaded moved the start (measured 2026-12-20).
  const first = await page.evaluate(() => {
    const sel = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]';
    const a = [...document.querySelectorAll<HTMLElement>(sel)].find(e => e.tabIndex >= 0 && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden');
    if (!a) return { text: '(nothing)', skip: false };
    const href = a.getAttribute('href') || '';
    // A page whose first stop is already inside its main region has no block to skip (WCAG 2.4.1
    // asks for a way past content repeated before it), so it passes without a skip link.
    const inMain = !!a.closest('main, [role="main"]');
    return { text: `${a.tagName.toLowerCase()} "${(a.getAttribute('aria-label') || a.textContent || '').trim().slice(0, 40)}"`, skip: (a.tagName === 'A' && href.startsWith('#')) || inMain };
  });
  return { ...base, firstTab: first.text, skipFirst: first.skip };
}

async function visit(context: BrowserContext, path: string, signedIn: boolean): Promise<Result> {
  const page = await context.newPage();
  const last = trackRequests(page);
  const result: Result = { path, signedIn, status: 0, violations: [], incomplete: 0, facts: null, error: '' };
  try {
    const res = await page.goto(BASE + path, { waitUntil: 'domcontentloaded', timeout: 60000 });
    result.status = res?.status() ?? 0;
    await settle(page, last);
    // The wordmark (AIME, the heart, AT) is a logo, and WCAG 1.4.3 asks no contrast of a logo's text.
    const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).exclude('.brand-at').analyze();
    result.violations = axe.violations.map(v => ({
      id: v.id, impact: (v.impact ?? 'minor') as Impact, help: v.help, helpUrl: v.helpUrl,
      nodes: v.nodes.length, targets: v.nodes.slice(0, 5).map(n => n.target.join(' ')),
      why: v.nodes.slice(0, 5).map(n => (n.failureSummary || '').replace(/\s+/g, ' ').slice(0, 300)),
    }));
    result.incomplete = axe.incomplete.length;
    result.facts = await pageChecks(page);
  } catch (e) {
    result.error = String((e as Error).message || e).slice(0, 300);
  }
  await closeAfterRenewal(page);
  return result;
}

/** What a page fails beyond axe, in words. */
function factFindings(f: PageFacts | null): string[] {
  if (!f) return [];
  const out: string[] = [];
  if (!f.skipFirst) out.push(`first Tab stop is ${f.firstTab}, outside the main region and not a skip link`);
  if (f.mains !== 1) out.push(`${f.mains} main regions, not one`);
  if (f.h1s !== 1) out.push(`${f.h1s} level-1 headings, not one`);
  if (!f.lang) out.push('no page language');
  return out;
}

// ── Report ───────────────────────────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

function writeReport(rows: Result[], started: Date): { byRule: Record<string, { impact: Impact; pages: number; nodes: number; help: string }> } {
  const byRule: Record<string, { impact: Impact; pages: number; nodes: number; help: string }> = {};
  for (const r of rows) for (const v of r.violations) {
    const e = byRule[v.id] ??= { impact: v.impact, pages: 0, nodes: 0, help: v.help };
    e.pages += 1; e.nodes += v.nodes;
  }
  const ruleRows = Object.entries(byRule).sort((a, b) => IMPACTS.indexOf(b[1].impact) - IMPACTS.indexOf(a[1].impact) || b[1].pages - a[1].pages)
    .map(([id, e]) => `<tr><td>${esc(e.impact)}</td><td>${esc(id)}</td><td>${esc(e.help)}</td><td>${e.pages}</td><td>${e.nodes}</td></tr>`).join('');
  const pageRows = rows.map(r => {
    const facts = factFindings(r.facts);
    const v = r.violations.map(x => `<div><b>${esc(x.impact)}</b> ${esc(x.id)} (${x.nodes}): <code>${esc(x.targets.join(' · ').slice(0, 300))}</code></div>`).join('');
    return `<tr><td><a href="${esc(BASE + r.path)}">${esc(r.path)}</a>${r.signedIn ? ' <i>signed in</i>' : ''}</td><td>${r.status}</td>
<td>${r.error ? `<div><b>error</b> ${esc(r.error)}</div>` : ''}${facts.map(f => `<div>${esc(f)}</div>`).join('')}${v || (facts.length || r.error ? '' : '–')}</td><td>${r.incomplete}</td></tr>`;
  }).join('');
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Accessibility sweep ${esc(BASE)} ${STAMP}</title>
<style>body{font:14px/1.4 system-ui,sans-serif;margin:24px;color:#1d1d1f}table{border-collapse:collapse;width:100%;margin-bottom:28px}td,th{border-bottom:1px solid #ddd;padding:6px 8px;vertical-align:top;text-align:left}code{font-size:12px}i{color:#555}</style></head><body>
<h1>Accessibility sweep: ${esc(BASE)}</h1>
<p>Started ${started.toISOString()}, ${rows.length} pages, Chromium at ${VIEWPORT.width}×${VIEWPORT.height}. axe-core with the rules tagged ${AXE_TAGS.join(', ')}, and four checks of this project: the first Tab stop is a skip link, one main region, one level-1 heading, a page language. "Needs review" is what axe could not decide.</p>
<h2>By rule</h2><table><thead><tr><th>Impact</th><th>Rule</th><th>What it asks</th><th>Pages</th><th>Elements</th></tr></thead><tbody>${ruleRows || '<tr><td colspan="5">No axe violation.</td></tr>'}</tbody></table>
<h2>By page</h2><table><thead><tr><th>Page</th><th>HTTP</th><th>Findings</th><th>Needs review</th></tr></thead><tbody>${pageRows}</tbody></table></body></html>`;
  writeFileSync(join(OUT, 'index.html'), html);
  writeFileSync(join(OUT, 'results.json'), JSON.stringify({ base: BASE, started, tags: AXE_TAGS, byRule, rows }, null, 1));
  return { byRule };
}

// ── Main ─────────────────────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const started = new Date();
  mkdirSync(OUT, { recursive: true });
  // --pages a,b visits exactly those paths (a page the sitemap does not know, such as the desktop
  // app's screens served from a folder); otherwise the node's own page list.
  const given = arg('pages');
  const pages = given
    // Without the leading slash, because Git Bash turns an argument that starts with / into a path.
    ? given.split(',').filter(Boolean).map((p) => ({ path: p.startsWith('/') ? p : `/${p}`, signedIn: false }))
    : await pageList({ base: BASE, fetchBase: FETCH_BASE, signedIn: SIGNED_IN, only: ONLY });
  console.log(`a11y sweep: ${pages.length} pages on ${BASE}`);
  const browser = await chromium.launch();
  const rows: Result[] = [];
  try {
    const anon = await browser.newContext({ viewport: VIEWPORT });
    const signed = SIGNED_IN ? await signInContext(await browser.newContext({ viewport: VIEWPORT }), 'chromium', BASE, credentials()) : null;
    for (const p of pages) {
      const r = await visit(p.signedIn && signed ? signed : anon, p.path, p.signedIn);
      rows.push(r);
      const facts = factFindings(r.facts);
      console.log(`  ${r.error ? 'error' : r.violations.length || facts.length ? 'found' : 'ok   '} ${p.path}${p.signedIn ? ' (signed in)' : ''}: ${r.violations.length} rule(s), ${facts.length} check(s)`);
    }
  } finally {
    await browser.close();
  }
  const { byRule } = writeReport(rows, started);
  const total = Object.values(byRule).reduce((n, e) => n + e.pages, 0);
  console.log(`\n${Object.keys(byRule).length} axe rule(s) broken, ${total} page-rule pair(s). Report: ${join(OUT, 'index.html')}`);
  if (FAIL_ON) {
    const floor = IMPACTS.indexOf(FAIL_ON);
    const failing = rows
      .filter(r => !EXCEPT.has(r.path.split('?')[0]))
      .map(r => ({ r, why: [
        ...r.violations.filter(v => IMPACTS.indexOf(v.impact) >= floor).map(v => `${v.id} (${v.impact}, ${v.nodes} element(s))`),
        ...factFindings(r.facts),
      ] }))
      .filter(x => x.why.length);
    if (EXCEPT.size) console.log(`Not counted: ${[...EXCEPT].join(', ')}`);
    if (failing.length) {
      console.log(`${failing.length} page(s) have a violation of impact ${FAIL_ON} or worse, or miss a page check.`);
      // GitHub keeps at most 10 error annotations per step: the first nine pages, then one line for the rest.
      if (process.env.GITHUB_ACTIONS === 'true') {
        const line = (s: string) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
        for (const { r, why } of failing.slice(0, 9)) {
          console.log(`::error title=Accessibility ${r.path}${r.signedIn ? ' (signed in)' : ''}::${line(why.join('; '))}`);
        }
        if (failing.length > 9) console.log(`::error title=Accessibility, ${failing.length - 9} more page(s)::${line(failing.slice(9).map(x => x.r.path).join(', '))}`);
      }
      process.exit(1);
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
