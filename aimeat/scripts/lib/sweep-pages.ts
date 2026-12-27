/**
 * @file scripts/lib/sweep-pages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a sweep over every page of a node needs, shared by the sweeps so the pages are
 *   listed once: the page list (the node's sitemap, the public views it leaves out, and signed in
 *   every Settings & Controls, admin and home page, read from the view files), the wait until a page
 *   has settled, a page close that waits for its session renewal, and the sign-in through the node's
 *   own dialog. Moved unchanged from scripts/safari-sweep.ts on 2026-12-20, with the settings it read
 *   (the node's address, signed in or not, the --only filter, the account) passed in, so that
 *   scripts/a11y-sweep.ts visits the same pages.
 * @structure page lists (sitemapPages, tabIds, sweepAddresses, pageList) · trackRequests · closeAfterRenewal ·
 *   settle · signInContext
 * @usage
 *   const pages = await pageList({ base, signedIn: true, only: '' });
 *   const last = trackRequests(page); await page.goto(url); await settle(page, last);
 * @version-history
 *   v1.1.1 — 2026-12-27 — settle() names the page types it reads, so a test can import it.
 *   v1.1.0 — 2026-12-23 — The three static front pages are in the list: the sandbox serves the web app's
 *     own front page, so a defect on the others was seen only in production.
 *   v1.0.0 — 2026-12-20 — Moved from scripts/safari-sweep.ts v1.0.1. One change on top of the move:
 *     with --sandbox the browser opens the sandbox's web address (sweepAddresses), because at its
 *     localhost address the web app does not start and the sweep judged empty pages.
 */
import type { BrowserContext, Page } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const AIMEAT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

// ── Page lists ───────────────────────────────────────────────────────────────────────────────

/** Public SPA views the sitemap leaves out (it lists what a search engine should find). Not
 *  /v1/spec: it answers the OpenAPI file as text/yaml, which a browser shows as plain text. */
const PUBLIC_EXTRA = ['/v1/connect-your-ai', '/v1/aimeat-os', '/v1/appcat', '/v1/appcat?view=community', '/v1/start',
  '/v1/publicknowledgeviewer', '/v1/portfolio',
  // The front pages a node can choose (AIMEAT_FRONT_PAGE); a node serves one of them at its root.
  '/front-os.html', '/front-start.html', '/front-demo.html'];
/** The home's own pages (public/spa.html matchRoute). */
const HOME_PAGES = ['/v1/home', '/v1/home?agents=1', '/v1/home?computers=1', '/v1/home?history=1', '/v1/home?trail=1',
  '/v1/home?overview=1', '/v1/home?new-agent=1', '/v1/home?new-goal=1'];
const SIGNED_IN_EXTRA = ['/v1/fleet', '/v1/members', '/v1/chat', '/v1/echat', '/v1/profile'];
/** Settings & Controls pages that need a token from a link and show only a refusal without one. */
const SKIP_TABS = new Set(['identify']);

async function sitemapPages(base: string): Promise<string[]> {
  const res = await fetch(`${base}/sitemap.xml`).catch(() => null);
  // A sandbox's sitemap is read from its localhost address; the browser opens its pages at
  // aimeat.localhost (SweepScope.fetchBase).
  if (!res?.ok) return ['/'];
  const xml = await res.text();
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map(m => m[1].replace(/^https?:\/\/[^/]+/, '') || '/')
    .filter(p => !/[?&]lang=es\b/.test(p));
}

/** The page ids a view file registers in its list `anchor` (profile.js TABS, admin.js NAV_GROUPS),
 *  in its own order: `{ id: '<tab>'` at the start of an entry. Throws when the anchor is gone, so a
 *  renamed list stops the sweep instead of leaving its pages out. */
function tabIds(file: string, anchor: string): string[] {
  const src = readFileSync(join(AIMEAT, 'public', 'views', file), 'utf8');
  const at = src.indexOf(anchor);
  if (at < 0) throw new Error(`views/${file} has no "${anchor}": the sweep reads its pages from there`);
  return [...new Set([...src.slice(at).matchAll(/^\s*\{ id: '([A-Za-z0-9-]+)'/gm)].map(m => m[1]))];
}

/** Whether a path has one of the comma-separated texts in it; no text keeps every path. */
export const matchesOnly = (path: string, only: string): boolean => !only || only.split(',').some(t => t && path.includes(t));

/** Which pages a sweep visits: `base` is the node's address, `only` keeps the paths that contain it, or one of several with commas between.
 *  `fetchBase` is the address Node reads the sitemap from when it differs from the browser's: a
 *  sandbox's pages run only at aimeat.localhost (at localhost the web app does not start, and a
 *  sweep judged 147 empty pages on 2026-12-20), and Node on Windows does not resolve that name. */
export interface SweepScope { base: string; signedIn: boolean; only: string; fetchBase?: string }

/** The two addresses of a node a sweep needs, from --base or the sandbox's state file. */
export function sweepAddresses(baseArg: string, sandbox: { baseUrl?: string; webUrl?: string } | null): { base: string; fetchBase: string } {
  const trim = (s: string) => s.replace(/\/$/, '');
  if (baseArg) return { base: trim(baseArg), fetchBase: trim(baseArg) };
  if (sandbox?.baseUrl) return { base: trim(sandbox.webUrl || sandbox.baseUrl), fetchBase: trim(sandbox.baseUrl) };
  return { base: 'https://aimeat.io', fetchBase: 'https://aimeat.io' };
}

export async function pageList(scope: SweepScope): Promise<{ path: string; signedIn: boolean }[]> {
  const pub = [...new Set([...(await sitemapPages(scope.fetchBase || scope.base)), ...PUBLIC_EXTRA])];
  const list = pub.map(path => ({ path, signedIn: false }));
  if (scope.signedIn) {
    const priv = [...HOME_PAGES, ...SIGNED_IN_EXTRA,
      ...tabIds('profile.js', 'const TABS').filter(t => !SKIP_TABS.has(t)).map(t => `/v1/profile?tab=${t}`),
      ...tabIds('admin.js', 'const NAV_GROUPS').map(t => `/v1/admin?tab=${t}`)];
    // The front page looks different signed in, so it is judged both ways.
    list.push(...['/', ...priv].map(path => ({ path, signedIn: true })));
  }
  return list.filter(p => matchesOnly(p.path, scope.only));
}

// ── Settle ───────────────────────────────────────────────────────────────────────────────────
// A page with the live stream open never reaches Playwright's networkidle, so a page counts as
// settled when no request (other than the stream) has started or ended for 800 ms, no loading
// mark is visible, and the amount of text has stayed the same for 1.5 s; at most 20 s. Network
// quiet alone was measured too early: a view waits on one answer before it asks the next, and
// three devices side by side load the machine, so the first run judged the app catalogue blank
// while its spinner still turned.

/**
 * The time of the last request event, or now while a request is still open. A request that is open
 * counts as activity: the first signed-in runs took a page whose session renewal was still waiting
 * for its answer as quiet, closed it, and the renewal's new refresh cookie never reached the browser;
 * the node then read the old cookie as reuse a minute later and ended the session.
 */
export function trackRequests(page: Page): () => number {
  let last = Date.now();
  const open = new Set<{ url(): string }>();
  // The live stream (GET /v1/events, lib/live-updates.js) stays open for the page's life.
  const counts = (r: { resourceType(): string; url(): string }) => r.resourceType() !== 'eventsource' && !/\/v1\/events\?/.test(r.url());
  page.on('request', r => { if (counts(r)) { open.add(r); last = Date.now(); } });
  const done = (r: { resourceType(): string; url(): string }) => { if (counts(r)) { open.delete(r); last = Date.now(); } };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  renewals.set(page, () => [...open].some(r => r.url().includes('/v1/auth/refresh')));
  return () => (open.size ? Date.now() : last);
}

/** Whether a page's session renewal is still waiting for its answer, per tracked page. */
const renewals = new WeakMap<Page, () => boolean>();

/**
 * Close a page, but never while its session renewal is open. A settle can end at its time limit
 * with a request still open, and in WebKit a renewal has waited longer than that (loads of 29 to
 * 37 s on 2026-12-11); closed then, the new refresh cookie is lost and the session ends a minute
 * later. Waits at most 60 s.
 */
export async function closeAfterRenewal(page: Page): Promise<void> {
  const open = renewals.get(page);
  const end = Date.now() + 60000;
  while (open?.() && Date.now() < end) await page.waitForTimeout(250).catch(() => {});
  await page.close().catch(() => {});   // closed already when the visit ran past its limit
}

/** The loading marks the views draw while they wait (the spinner, the poster's loading line). */
const LOADING = '.spinner, .loading-mark, .loading-text, [aria-busy="true"]';

/** What settle() reads in the page. The scripts and tests compile without the browser's types. */
interface PageDocument { body: { innerText: string } | null; querySelectorAll(sel: string): Iterable<{ offsetParent: unknown }> }

export async function settle(page: Page, lastActivity: () => number, maxMs = 20000): Promise<void> {
  const end = Date.now() + maxMs;
  await page.waitForLoadState('load', { timeout: maxMs }).catch(() => {});
  let lastText = -1; let stableSince = Date.now();
  while (Date.now() < end) {
    await page.waitForTimeout(250);
    const now = await page.evaluate((sel) => {
      const { document } = globalThis as unknown as { document: PageDocument };
      return {
        text: (document.body?.innerText ?? '').length,
        busy: [...document.querySelectorAll(sel)].some(e => e.offsetParent !== null),
      };
    }, LOADING).catch(() => ({ text: 0, busy: false }));
    if (now.text !== lastText) { lastText = now.text; stableSince = Date.now(); }
    if (!now.busy && Date.now() - lastActivity() >= 800 && Date.now() - stableSince >= 1500) break;
  }
  await page.waitForTimeout(300);
}

// ── Sign in ──────────────────────────────────────────────────────────────────────────────────

/**
 * Sign in through the node's own dialog in `context`, a context of its own, and return it, which then
 * opens the signed-in pages. Every device and engine signs in separately: every page load renews the
 * session with its refresh cookie, which is rotated on each use, so contexts that shared one
 * sign-in's cookie used a rotated-away copy, the node read it as reuse and ended the session, and
 * the pages after it showed the sign-in page (2026-12-11, 34 pages on the first signed-in run).
 */
export async function signInContext(context: BrowserContext, engine: string, base: string,
  account: { user: string; password: string }): Promise<BrowserContext> {
  const page = await context.newPage();
  const last = trackRequests(page);
  await page.goto(`${base}/v1/home`, { waitUntil: 'domcontentloaded' });
  await settle(page, last);
  await page.evaluate(() => (globalThis as unknown as { AIMEAT?: { auth?: { showLoginModal?: (o: object) => void } } }).AIMEAT?.auth?.showLoginModal?.({}));
  await page.fill('#aimeat-username', account.user);
  await page.fill('#aimeat-password', account.password);
  await page.click('#aimeat-go-btn');
  const ok = await page.waitForFunction(() => !!localStorage.getItem('aimeat_session'), null, { timeout: 20000 }).then(() => true, () => false);
  if (!ok) throw new Error(`sign-in failed in ${engine}: the dialog did not store a session`);
  await settle(page, last);
  await closeAfterRenewal(page);
  return context;
}
