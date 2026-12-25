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
 *   focus order follows the reading order, and whether a dialog keeps the focus: those are a person's
 *   test (ACCESSIBILITY.md, Known limitations). axe reports what it cannot decide as "incomplete";
 *   the report counts them and does not judge them.
 *
 *   LOOKS. --looks light,dark,phone visits every page in each look, side by side: light and dark at
 *   1280 px, phone at 390 px in light. In dark only the rules that read colours run (LOOKS below), as
 *   the structure is the same page's.
 *
 *   OPENED. --open also checks what a page keeps closed (scripts/lib/a11y-open.ts): folds, menus and
 *   the sign-in box in each view, and on a sandbox the dialogs behind buttons named New, Add, Edit and
 *   the like. A finding there names what was open, and is counted once per page.
 *
 *   STARTING PAGES. --templates adds every page an app can be started from (GET /v1/app-templates,
 *   kinds genre and app-shell), each opened on an app address of its own, as a published copy is.
 *
 *   PAGES. The same pages as pnpm safari:sweep, from scripts/lib/sweep-pages.ts: the node's sitemap
 *   and the public views it leaves out, and with --signed-in every Settings & Controls, admin and
 *   home page. Without --open it presses nothing.
 * @structure args · checks (axeScan, pageChecks) · visit · templates · report · main
 * @usage
 *   cd aimeat && pnpm a11y:sweep --sandbox --signed-in     # the sandbox node, its first owner
 *   pnpm a11y:sweep --base https://aimeat.io               # public pages of a node
 *   A11Y_SWEEP_USER=... A11Y_SWEEP_PASSWORD=... pnpm a11y:sweep --base <url> --signed-in
 *   pnpm a11y:sweep --sandbox --signed-in --looks light,dark,phone --open --templates   # what the nightly runs
 *   Options: --only <text,text> --out <dir> --fail-on critical|serious|moderate|minor
 *     --only-templates                 the starting pages and nothing else
 *     --workers 3                      pages open at the same time in each look (default 1)
 *     --except v1/docs,v1/x            pages reported but not counted by --fail-on: a known limitation
 *                                      named in ACCESSIBILITY.md, such as Swagger UI's own markup
 *     --pages index.html,server.html   visit exactly these paths under --base, signed out
 *   Git Bash turns an argument that starts with / into a Windows path: --only profile, not /v1/profile.
 *   Exit 1 when --fail-on is given and a page has a violation of that impact or worse, or misses one
 *   of the four page checks. The report is <out>/index.html. Under GitHub Actions each failing page is
 *   also an error annotation titled "Accessibility <path>", which the nightly's issue job copies.
 * @version-history
 *   v1.2.1 — 2026-12-25 — A run with no page fails, and --fail-on counts a page that answered 4xx or 5xx.
 *   v1.2.0 — 2026-12-23 — --looks, --open, --templates and --only-templates: dark mode, phone width, opened
 *     dialogs and menus, and the pages apps are started from (wish-accessibility-production-contrast-a-wider-nightly-sweep-ever).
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
import { matchesOnly, pageList, sweepAddresses, trackRequests, closeAfterRenewal, settle, signInContext } from './lib/sweep-pages.js';
import { openEach } from './lib/a11y-open.js';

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
const DESKTOP = { width: 1280, height: 900 };
/** The looks a page is checked in. `rules` narrows axe to the rules that read colours. */
const LOOKS = {
  light: { viewport: DESKTOP, theme: 'light', rules: null },
  dark: { viewport: DESKTOP, theme: 'dark', rules: ['color-contrast', 'link-in-text-block'] },
  phone: { viewport: { width: 390, height: 844 }, theme: 'light', rules: null },
} as const;
type Look = keyof typeof LOOKS;
const looks = (arg('looks') || 'light').split(',').filter(Boolean) as Look[];
for (const l of looks) if (!(l in LOOKS)) throw new Error(`--looks takes ${Object.keys(LOOKS).join(', ')}`);
const OPEN = flag('open');
/** Pages open at the same time in each look. */
const WORKERS = Number(arg('workers', '1'));
if (!Number.isInteger(WORKERS) || WORKERS < 1 || WORKERS > 8) throw new Error('--workers takes a whole number from 1 to 8');

function credentials(): { user: string; password: string } {
  if (sandbox) return { user: sandbox.owners[0].name, password: sandbox.owners[0].password };
  const user = process.env.A11Y_SWEEP_USER ?? '';
  const password = process.env.A11Y_SWEEP_PASSWORD ?? '';
  if (!user || !password) throw new Error('--signed-in needs A11Y_SWEEP_USER and A11Y_SWEEP_PASSWORD, or --sandbox');
  return { user, password };
}

// ── Checks ───────────────────────────────────────────────────────────────────────────────────

/** `why`: axe's own words for the first elements, with the measured numbers (a contrast ratio and its colours). */
/** `state`: what was open when it was found; empty for the page as it loads. */
interface Violation { id: string; impact: Impact; help: string; helpUrl: string; nodes: number; targets: string[]; why: string[]; state: string }
interface PageFacts { lang: string; mains: number; h1s: number; firstTab: string; skipFirst: boolean; title: string }
interface Target { path: string; signedIn: boolean; template?: { url: string; html: string; follows: boolean } }
interface Result { path: string; look: Look; opened: number; skipped: string[]; signedIn: boolean; status: number; violations: Violation[]; incomplete: number; facts: PageFacts | null; error: string }

/** The four things axe does not check here, measured on the page as a keyboard user meets it. */
async function pageChecks(page: import('playwright-core').Page): Promise<PageFacts> {
  const base = await page.evaluate(() => ({
    lang: document.documentElement.lang,
    mains: document.querySelectorAll('main, [role="main"]').length,
    h1s: [...document.querySelectorAll('h1, [role="heading"][aria-level="1"]')].filter(h => h.checkVisibility()).length,
    title: document.title,
  }));
  // The first Tab stop is read from the document order, not by pressing Tab: Chrome starts Tab from
  // the element that last had the focus, even after blur(), and a view that focused a field while it
  // loaded moved the start (measured 2026-12-20).
  const first = await page.evaluate(() => {
    const sel = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]';
    const a = [...document.querySelectorAll<HTMLElement>(sel)].find(e => e.tabIndex >= 0 && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden');
    if (!a) return { text: '(nothing)', skip: true };   // no control, so nothing to pass by
    const href = a.getAttribute('href') || '';
    // A page whose first stop is already inside its main region has no block to skip (WCAG 2.4.1
    // asks for a way past content repeated before it), so it passes without a skip link.
    const inMain = !!a.closest('main, [role="main"]');
    return { text: `${a.tagName.toLowerCase()} "${(a.getAttribute('aria-label') || a.textContent || '').trim().slice(0, 40)}"`, skip: (a.tagName === 'A' && href.startsWith('#')) || inMain };
  });
  return { ...base, firstTab: first.text, skipFirst: first.skip };
}

async function visit(context: BrowserContext, target: Target, look: Look, seen: Set<string>): Promise<Result> {
  const { path, signedIn, template } = target;
  const page = await context.newPage();
  const last = trackRequests(page);
  const result: Result = { path, look, opened: 0, skipped: [], signedIn, status: 0, violations: [], incomplete: 0, facts: null, error: '' };
  /** Rule and element pairs already reported for this page, so an opened state adds only its own. */
  const known = new Set<string>();
  /** Findings as rule and element pairs. A toast that fades, or a page still loading on a busy machine, gives
   *  one that is gone a moment later, so scan() measures again after a pause and keeps what is in both. */
  const run = async () => {
    // The wordmark (AIME, the heart, AT) is a logo, and WCAG 1.4.3 asks no contrast of a logo's text.
    // It stands in a page's top bar and in the sign-in box.
    const builder = new AxeBuilder({ page }).exclude('.brand-at').exclude('.aimeat-mark b');
    const rules = LOOKS[look].rules;
    const axe = await (rules ? builder.withRules([...rules]) : builder.withTags(AXE_TAGS)).analyze();
    return { violations: axe.violations, incomplete: axe.incomplete.length };
  };
  const scan = async (state: string) => {
    const pairs = (r: Awaited<ReturnType<typeof run>>) => r.violations.flatMap(v => v.nodes.map(n => `${v.id} ${n.target.join(' ')}`));
    /** With the measured colours, so a message box measured in the middle of its fade is not found twice. */
    const measured = (r: Awaited<ReturnType<typeof run>>) => new Map<string, string | undefined>(r.violations.flatMap(v => v.nodes.map(n =>
      [`${v.id} ${n.target.join(' ')}`, v.id.startsWith('color-contrast') ? n.failureSummary : ''] as const)));
    const first = await run();
    let confirmed = first;
    let seenFirst = new Set(pairs(first).filter(p => !known.has(p)));
    if (seenFirst.size) {
      await page.waitForTimeout(state ? 1000 : 3000);
      await settle(page, last);
      confirmed = await run();
      const [before, after] = [measured(first), measured(confirmed)];
      seenFirst = new Set([...seenFirst].filter(p => before.get(p) === after.get(p)));
    }
    for (const v of confirmed.violations) {
      const fresh = v.nodes.filter(n => seenFirst.has(`${v.id} ${n.target.join(' ')}`));
      fresh.forEach(n => known.add(`${v.id} ${n.target.join(' ')}`));
      if (!fresh.length) continue;
      result.violations.push({
        id: v.id, impact: (v.impact ?? 'minor') as Impact, help: v.help, helpUrl: v.helpUrl, state,
        nodes: fresh.length, targets: fresh.slice(0, 5).map(n => n.target.join(' ')),
        why: fresh.slice(0, 5).map(n => (n.failureSummary || '').replace(/\s+/g, ' ').slice(0, 300)),
      });
    }
    if (!state) result.incomplete = confirmed.incomplete;
  };
  try {
    if (template) await page.route(template.url, r => r.fulfill({ contentType: 'text/html; charset=utf-8', body: template.html }));
    const res = await page.goto(template?.url ?? BASE + path, { waitUntil: 'domcontentloaded', timeout: 60000 });
    result.status = res?.status() ?? 0;
    await settle(page, last);
    // On a busy machine the network can be quiet before the page has drawn. A page that never shows a
    // heading is measured as it stands, and is named for it below.
    await page.waitForFunction(() => [...document.querySelectorAll('h1, [role="heading"][aria-level="1"]')].some(h => h.checkVisibility()), null, { timeout: 45000 }).catch(() => undefined);
    await settle(page, last);   // the heading is drawn first and the page's data is asked for after it
    await scan('');
    // The page's structure is the same in dark, so its four checks are made in the other looks.
    if (look !== 'dark') result.facts = await pageChecks(page);
    if (OPEN) Object.assign(result, await openEach(page, { seen, pressNamed: !!sandbox && !template, signedIn, signInBox: !signedIn && !template }, scan));
  } catch (e) {
    result.error = String((e as Error).message || e).slice(0, 300);
  }
  await closeAfterRenewal(page);
  return result;
}

// ── The pages an app is started from ─────────────────────────────────────────────────────────

/** Every shipped starting page, to be answered at an app address of its own: the node serves the kit
 *  and its styles there, and nothing is published for the check. */
const TEMPLATE_PATH = '/app-template/';
async function templateTargets(): Promise<Target[]> {
  const read = async (path: string) => {
    const res = await fetch(FETCH_BASE + path);
    if (!res.ok) throw new Error(`${path} answered ${res.status}`);
    return res;
  };
  const index = (await (await read('/v1/app-templates')).json()) as { data: { templates: { id: string; kind: string; light?: string; source?: string }[] } };
  // A genre that grew out of a person's app (source design-book) is that person's page, not a shipped one.
  const pages = index.data.templates.filter(t => (t.kind === 'genre' || t.kind === 'app-shell') && t.source !== 'design-book');
  const node = new URL(BASE);
  return Promise.all(pages.map(async (t) => ({
    path: TEMPLATE_PATH + t.id, signedIn: false,
    template: {
      url: `${node.protocol}//a11y-${t.id}.apps.${node.host}/`,
      html: await (await read(`/v1/app-templates/${t.id}?format=raw`)).text(),
      follows: t.light !== 'fixed',
    },
  })));
}

/** What a page fails beyond axe, in words. */
function factFindings({ facts: f, path }: Pick<Result, 'facts' | 'path'>): string[] {
  if (!f) return [];
  const out: string[] = [];
  // WCAG 2.4.1 is about blocks repeated on several pages, and an app's starting page is one page.
  if (!f.skipFirst && !path.startsWith(TEMPLATE_PATH)) out.push(`first Tab stop is ${f.firstTab}, outside the main region and not a skip link`);
  if (f.mains !== 1) out.push(`${f.mains} main regions, not one`);
  if (f.h1s !== 1) out.push(`${f.h1s} level-1 headings, not one`);
  if (!f.lang) out.push('no page language');
  return out;
}

// ── Report ───────────────────────────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

function writeReport(rows: Result[], started: Date): { byRule: Record<string, { impact: Impact; pages: number; nodes: number; help: string }> } {
  const byRule: Record<string, { impact: Impact; pages: number; nodes: number; help: string }> = {};
  for (const r of rows) for (const [i, v] of r.violations.entries()) {
    const e = byRule[v.id] ??= { impact: v.impact, pages: 0, nodes: 0, help: v.help };
    if (r.violations.findIndex(x => x.id === v.id) === i) e.pages += 1;   // one page, however many opened states
    e.nodes += v.nodes;
  }
  const ruleRows = Object.entries(byRule).sort((a, b) => IMPACTS.indexOf(b[1].impact) - IMPACTS.indexOf(a[1].impact) || b[1].pages - a[1].pages)
    .map(([id, e]) => `<tr><td>${esc(e.impact)}</td><td>${esc(id)}</td><td>${esc(e.help)}</td><td>${e.pages}</td><td>${e.nodes}</td></tr>`).join('');
  const pageRows = rows.map(r => {
    const facts = factFindings(r);
    const v = r.violations.map(x => `<div><b>${esc(x.impact)}</b> ${esc(x.id)} (${x.nodes})${x.state ? `, ${esc(x.state)}` : ''}: <code>${esc(x.targets.join(' · ').slice(0, 300))}</code></div>`).join('');
    const left = r.skipped.length ? `<div><i>not opened: ${esc(r.skipped.join(', ').slice(0, 300))}</i></div>` : '';
    return `<tr><td><a href="${esc(BASE + r.path)}">${esc(r.path)}</a>${r.signedIn ? ' <i>signed in</i>' : ''}</td><td>${r.look}</td><td>${r.status}</td>
<td>${r.error ? `<div><b>error</b> ${esc(r.error)}</div>` : ''}${facts.map(f => `<div>${esc(f)}</div>`).join('')}${v || (facts.length || r.error ? '' : '–')}${left}</td><td>${r.opened}</td><td>${r.incomplete}</td></tr>`;
  }).join('');
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Accessibility sweep ${esc(BASE)} ${STAMP}</title>
<style>body{font:14px/1.4 system-ui,sans-serif;margin:24px;color:#1d1d1f}table{border-collapse:collapse;width:100%;margin-bottom:28px}td,th{border-bottom:1px solid #ddd;padding:6px 8px;vertical-align:top;text-align:left}code{font-size:12px}i{color:#555}</style></head><body>
<h1>Accessibility sweep: ${esc(BASE)}</h1>
<p>Started ${started.toISOString()}, ${rows.length} page views, Chromium, looks ${looks.map(l => `${l} (${LOOKS[l].viewport.width}×${LOOKS[l].viewport.height})`).join(', ')}. axe-core with the rules tagged ${AXE_TAGS.join(', ')}, and four checks of this project: the first Tab stop is a skip link, one main region, one level-1 heading, a page language. "Needs review" is what axe could not decide.</p>
<h2>By rule</h2><table><thead><tr><th>Impact</th><th>Rule</th><th>What it asks</th><th>Pages</th><th>Elements</th></tr></thead><tbody>${ruleRows || '<tr><td colspan="5">No axe violation.</td></tr>'}</tbody></table>
<h2>By page</h2><table><thead><tr><th>Page</th><th>Look</th><th>HTTP</th><th>Findings</th><th>Opened</th><th>Needs review</th></tr></thead><tbody>${pageRows}</tbody></table></body></html>`;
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
  const pages: Target[] = flag('only-templates') ? [] : given
    // Without the leading slash, because Git Bash turns an argument that starts with / into a path.
    ? given.split(',').filter(Boolean).map((p) => ({ path: p.startsWith('/') ? p : `/${p}`, signedIn: false }))
    : await pageList({ base: BASE, fetchBase: FETCH_BASE, signedIn: SIGNED_IN, only: ONLY });
  if (flag('templates') || flag('only-templates')) pages.push(...(await templateTargets()).filter(t => matchesOnly(t.path, ONLY)));
  if (!pages.length) throw new Error(`no page to check on ${BASE}`);
  console.log(`a11y sweep: ${pages.length} pages on ${BASE}, in ${looks.join(', ')}`);
  const browser = await chromium.launch();
  const rows: Result[] = [];
  try {
    // One look is one line of work with contexts of its own, and the looks run side by side.
    await Promise.all(looks.map(async (look) => {
      const context = async () => {
        const ctx = await browser.newContext({ viewport: LOOKS[look].viewport });
        await ctx.addInitScript((mode) => { try { localStorage.setItem('aimeat-theme', mode); } catch { /* a frame without storage keeps its own look */ } }, LOOKS[look].theme);
        return ctx;
      };
      const seen = new Set<string>();
      // A starting page whose light is fixed is the same page in dark.
      const queue = pages.filter(p => !(look === 'dark' && p.template && !p.template.follows));
      // Each worker has contexts of its own and takes the next page of the look's queue.
      await Promise.all(Array.from({ length: WORKERS }, async () => {
        const anon = await context();
        const signed = SIGNED_IN ? await signInContext(await context(), 'chromium', BASE, credentials()) : null;
        for (let p = queue.shift(); p; p = queue.shift()) {
          const ctx = p.signedIn && signed ? signed : anon;
          let r = await visit(ctx, p, look, seen);
          if (r.error) r = await visit(ctx, p, look, seen);   // a timeout or a crashed tab gets one more try
          rows.push(r);
          const facts = factFindings(r);
          console.log(`  ${r.error ? 'error' : r.violations.length || facts.length ? 'found' : 'ok   '} ${look} ${p.path}${p.signedIn ? ' (signed in)' : ''}: ${r.violations.length} rule(s), ${facts.length} check(s)${OPEN ? `, ${r.opened} opened` : ''}${r.error ? ` · ${r.error.split('\n')[0]}` : ''}`);
          for (const v of r.violations) console.log(`          ${v.id}${v.state ? ` (${v.state})` : ''}: ${v.targets[0]}`);
        }
      }));
    }));
    // The workers finish in any order; the report keeps the order of the page list.
    const order = new Map(pages.map((p, i) => [`${p.path} ${p.signedIn}`, i]));
    rows.sort((a, b) => order.get(`${a.path} ${a.signedIn}`)! - order.get(`${b.path} ${b.signedIn}`)! || looks.indexOf(a.look) - looks.indexOf(b.look));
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
        ...(r.error ? [`not checked: ${r.error}`] : []),
        // An error page passes every rule and says nothing about the page it stands for.
        ...(r.status >= 400 ? [`not checked: the page answered ${r.status}`] : []),
        ...r.violations.filter(v => IMPACTS.indexOf(v.impact) >= floor).map(v => `${v.id} (${v.impact}, ${v.nodes} element(s)${v.state ? `, ${v.state}` : ''})`),
        ...factFindings(r),
      ] }))
      .filter(x => x.why.length);
    if (EXCEPT.size) console.log(`Not counted: ${[...EXCEPT].join(', ')}`);
    if (failing.length) {
      console.log(`${failing.length} page(s) have a violation of impact ${FAIL_ON} or worse, or miss a page check.`);
      // GitHub keeps at most 10 error annotations per step: the first nine pages, then one line for the rest.
      if (process.env.GITHUB_ACTIONS === 'true') {
        const line = (s: string) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
        for (const { r, why } of failing.slice(0, 9)) {
          console.log(`::error title=Accessibility ${r.path} (${r.look}${r.signedIn ? ', signed in' : ''})::${line(why.join('; '))}`);
        }
        if (failing.length > 9) console.log(`::error title=Accessibility, ${failing.length - 9} more page(s)::${line(failing.slice(9).map(x => x.r.path).join(', '))}`);
      }
      process.exit(1);
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
