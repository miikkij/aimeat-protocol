/**
 * @file scripts/safari-sweep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Open every page of a node in WebKit, the engine of Safari, as a Mac, an iPhone and an
 *   iPad, open the same page in Chromium at the same size, and list what Safari does differently:
 *   a script error only WebKit throws, a page that stays blank or loses its content, a page wider
 *   than the phone, and how much of the picture differs. Writes one HTML report with the
 *   screenshots of both engines and a difference picture per page and device.
 *
 *   WHY IT EXISTS. On 2026-12-01 the Agents view in Settings & Controls never opened in Safari and
 *   opened in Chrome; the home page was white on Safari 15.6. Each was found by hand, one page at a
 *   time. The unit test safari-floor.test.ts keeps the known APIs out of the served code, but no
 *   test opened a page in Safari, so a page that breaks or looks wrong there was found by a person.
 *
 *   WHAT IT CANNOT SEE. Playwright's WebKit is the current engine (27.x), not the Safari of an old
 *   iOS, and it runs on this machine, not on Apple's frameworks: fonts, video codecs and the iOS
 *   keyboard differ, and Web Push does not work in it (see WEBKIT_PUSH_STUB). An old Safari is held
 *   by safari-floor.test.ts and by a real device.
 *
 *   PAGES. The public pages are the node's own sitemap.xml plus the public SPA views the sitemap
 *   does not list. Signed in, every Settings & Controls page (the TABS of views/profile.js), every
 *   admin page (views/admin.js, for an operator) and the home's pages. The lists are read from
 *   the files, so a new page is in the sweep without an edit here.
 *
 *   SIGNED IN. The sweep signs in through the node's own dialog once per device and engine, so six
 *   sessions, because a session's refresh cookie is rotated on every page load and cannot be
 *   shared between two browsers (see signIn). The account comes from SAFARI_SWEEP_USER and
 *   SAFARI_SWEEP_PASSWORD, or from the sandbox's first owner with --sandbox. It only opens pages:
 *   it presses nothing. The names have no AIMEAT_ prefix: those are the node's own settings, and
 *   the node warns at start about one it does not know.
 * @structure args · devices · page lists · settle · signIn · visit · pixelDiff · verdict · report · main
 * @usage
 *   cd aimeat && pnpm safari:sweep                         # public pages of https://aimeat.io
 *   SAFARI_SWEEP_USER=... SAFARI_SWEEP_PASSWORD=... pnpm safari:sweep --signed-in
 *   pnpm safari:sweep --sandbox --signed-in                # the sandbox node, its first owner
 *   Options: --base <url> --devices mac,iphone,ipad --only <text> --out <dir> --diff 0.3 --locale fi-FI
 *   Git Bash turns an argument that starts with / into a Windows path: --only profile, not /v1/profile.
 *   Exit 1 when a page fails in WebKit and not in Chromium. The report is <out>/index.html.
 * @version-history
 *   v1.0.0 — 2026-12-11 — Initial.
 *   v1.0.1 — 2026-12-11 — A page closes only after its session renewal has answered.
 *   v1.0.2 — 2026-12-20 — The page lists, the settle, the page close and the sign-in moved unchanged
 *     to scripts/lib/sweep-pages.ts, which scripts/a11y-sweep.ts uses too. With --sandbox the browser
 *     opens the sandbox's aimeat.localhost address: at localhost the web app does not start, so both
 *     engines showed the same empty page and nothing could differ.
 */
import { chromium, webkit, devices as pwDevices, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageList as sweepPageList, sweepAddresses, trackRequests, closeAfterRenewal, settle, signInContext } from './lib/sweep-pages.js';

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
/** Above this share of differing pixels a page is named for a look. Font widths alone move a line
 *  break and everything under it: on 2026-12-11 most pages that looked the same differed 5–30 %. */
const DIFF_LIMIT = Number(arg('diff', '0.3'));
const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const OUT = resolve(arg('out') || join(AIMEAT, 'test-results', 'safari-sweep', STAMP));
/** A screenshot stops at this many CSS pixels: a long page is judged by its top. */
const MAX_SHOT_HEIGHT = 5000;

// ── Devices ──────────────────────────────────────────────────────────────────────────────────
// Each device is opened twice at the same size: in WebKit (what is judged) and in Chromium (the
// reference). Chromium takes isMobile and hasTouch too, so a phone layout is compared with a phone
// layout, not with a desktop.

interface Device { id: string; label: string; options: Parameters<Browser['newContext']>[0] }
const LOCALE = arg('locale', 'fi-FI');
const DEVICES: Device[] = [
  { id: 'mac', label: 'Mac (1440×900)', options: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: LOCALE } },
  { id: 'iphone', label: 'iPhone 15', options: { ...pwDevices['iPhone 15'], locale: LOCALE } },
  { id: 'ipad', label: 'iPad Pro 11', options: { ...pwDevices['iPad Pro 11'], locale: LOCALE } },
];
/**
 * Playwright's WebKit on Windows freezes the whole page in PushManager.getSubscription(): the
 * promise never settles and the page's main thread stops answering, so even a screenshot waits
 * forever (measured 2026-12-11; Chromium answers "no subscription" at once, and Safari supports Web
 * Push since 16). The Notifications page asks it on open, so WebKit pages get the answer Safari gives
 * a browser that never subscribed. Added to WebKit contexts only.
 */
const WEBKIT_PUSH_STUB = `if (window.PushManager) PushManager.prototype.getSubscription = function () { return Promise.resolve(null); };`;

async function newContext(browser: Browser, options: Parameters<Browser['newContext']>[0]): Promise<BrowserContext> {
  const context = await browser.newContext(options);
  if (browser.browserType().name() === 'webkit') await context.addInitScript(WEBKIT_PUSH_STUB);
  return context;
}

const wanted = arg('devices') ? arg('devices').split(',') : DEVICES.map(d => d.id);
const RUN_DEVICES = DEVICES.filter(d => wanted.includes(d.id));

// ── Pages, settle and sign-in: scripts/lib/sweep-pages.ts, shared with scripts/a11y-sweep.ts ──

const SCOPE = { base: BASE, fetchBase: FETCH_BASE, signedIn: SIGNED_IN, only: ONLY };
const pageList = () => sweepPageList(SCOPE);

function credentials(): { user: string; password: string } {
  if (sandbox) return { user: sandbox.owners[0].name, password: sandbox.owners[0].password };
  const user = process.env.SAFARI_SWEEP_USER ?? '';
  const password = process.env.SAFARI_SWEEP_PASSWORD ?? '';
  if (!user || !password) throw new Error('--signed-in needs SAFARI_SWEEP_USER and SAFARI_SWEEP_PASSWORD, or --sandbox');
  return { user, password };
}

/** Sign in through the node's own dialog in a context of its own, with WebKit's push answer
 *  (newContext); why every device and engine signs in separately is at signInContext. */
async function signIn(browser: Browser, engine: string, options: Parameters<Browser['newContext']>[0]): Promise<BrowserContext> {
  return signInContext(await newContext(browser, options), engine, BASE, credentials());
}

// ── Visit ────────────────────────────────────────────────────────────────────────────────────

interface Visit {
  status: number; finalPath: string; errors: string[]; consoleErrors: string[]; failed: string[];
  textLength: number; overflowX: number; viewportWidth: number; shot: string; loadMs: number;
  /** The page held a session when it was judged (the auth lib's stored session). */
  session: boolean;
}

/** WebKit's own notices that are not a fault of the page. The viewport meta names
 *  interactive-widget for Chrome on Android, whose keyboard otherwise covers the reply field;
 *  Safari ignores the key and says so. A ResizeObserver that changes a size inside its own
 *  callback gets the rest of its notifications in the next frame, and WebKit reports that as an
 *  error event where Chromium mostly does not; nothing is lost. */
const WEBKIT_NOTICES = [/Viewport argument key "interactive-widget" not recognized/, /^ResizeObserver loop completed with undelivered notifications/];

/** One error message without the parts that differ between engines and runs (addresses, hashes). */
const norm = (s: string) => s.replace(/https?:\/\/\S+/g, '<url>').replace(/\?v=[\w-]+/g, '').replace(/\d+/g, 'N').slice(0, 160);

/** A visit has this long in all. A page that stops answering (on 2026-12-11 WebKit hung on the
 *  Notifications page) is recorded as a failure, and the sweep goes on with the next page. */
const VISIT_LIMIT_MS = 90000;

async function visit(context: BrowserContext, path: string, shotFile: string): Promise<Visit> {
  const page = await context.newPage();
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<Visit>((done) => {
    timer = setTimeout(() => {
      void page.close({ runBeforeUnload: false }).catch(() => {});
      done({ status: 0, finalPath: path, errors: [`the page did not answer within ${VISIT_LIMIT_MS / 1000} s`], consoleErrors: [], failed: [],
        textLength: 0, overflowX: 0, viewportWidth: 0, shot: shotFile, loadMs: VISIT_LIMIT_MS, session: false });
    }, VISIT_LIMIT_MS);
  });
  try {
    return await Promise.race([visitPage(page, path, shotFile), limit]);
  } finally {
    clearTimeout(timer);
  }
}

async function visitPage(page: Page, path: string, shotFile: string): Promise<Visit> {
  const errors: string[] = [];
  const consoleErrors: string[] = [];
  const failed: string[] = [];
  page.on('pageerror', e => {
    const text = String(e.message || e);
    if (!WEBKIT_NOTICES.some(re => re.test(text))) errors.push(text.slice(0, 300));
  });
  page.on('console', m => {
    // "Failed to load resource" is the HTTP answer the response listener below records with its
    // address; the console words it per engine ("410 ()" in WebKit, "410 (Gone)" in Chromium).
    if (m.type() === 'error' && !/^Failed to load resource/.test(m.text()) && !WEBKIT_NOTICES.some(re => re.test(m.text()))) consoleErrors.push(m.text().slice(0, 300));
  });
  page.on('requestfailed', r => {
    const err = r.failure()?.errorText ?? '';
    // A navigation away cancels what the page had open; that is not a failure of the page.
    if (r.url().startsWith(BASE) && !/abort|cancel/i.test(err)) failed.push(`${r.resourceType()} ${r.url().slice(BASE.length)} ${err}`);
  });
  page.on('response', r => {
    if (r.url().startsWith(BASE) && r.status() >= 400) failed.push(`HTTP ${r.status()} ${r.request().method()} ${r.url().slice(BASE.length).split('?')[0]}`);
  });
  const last = trackRequests(page);
  const t0 = Date.now();
  const resp = await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(e => { errors.push(`navigation: ${String(e).slice(0, 200)}`); return null; });
  await settle(page, last);
  const loadMs = Date.now() - t0;
  const m = await page.evaluate(() => {
    const doc = document.scrollingElement ?? document.documentElement;
    return {
      text: (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().length,
      scrollWidth: doc.scrollWidth, innerWidth: window.innerWidth, height: doc.scrollHeight,
      path: location.pathname + location.search,
      session: !!localStorage.getItem('aimeat_session'),
    };
  }).catch(() => ({ text: 0, scrollWidth: 0, innerWidth: 0, height: 0, path: path, session: false }));
  const height = Math.min(Math.max(m.height, 1), MAX_SHOT_HEIGHT);
  // The device's own width, not innerWidth: Chromium's phone mode widens the layout viewport to fit
  // a too-wide page (innerWidth 521 on a 393 px phone), which hides the overflow it is asked about.
  const width = page.viewportSize()?.width ?? m.innerWidth;
  await page.screenshot({ path: shotFile, scale: 'css', fullPage: true, clip: { x: 0, y: 0, width: Math.max(width, 1), height } })
    .catch(() => page.screenshot({ path: shotFile, scale: 'css' }).catch(() => {}));
  await closeAfterRenewal(page);
  return {
    status: resp?.status() ?? 0, finalPath: m.path, errors, consoleErrors, failed, textLength: m.text, session: m.session,
    overflowX: Math.max(0, Math.max(m.scrollWidth, m.innerWidth) - width), viewportWidth: width, shot: shotFile, loadMs,
  };
}

// ── Pixel difference ─────────────────────────────────────────────────────────────────────────
// Both screenshots are drawn into a canvas in Chromium and compared per pixel. Where the heights
// differ, the extra part counts as different. The ratio reads the layout at a glance and is large
// whenever the data differs (a clock, a feed), so it is evidence for a person, never a verdict.

async function pixelDiff(page: Page, a: string, b: string, out: string): Promise<number> {
  if (!existsSync(a) || !existsSync(b)) return 1;
  const toUrl = (f: string) => `data:image/png;base64,${readFileSync(f).toString('base64')}`;
  const res = await page.evaluate(async ([ua, ub]) => {
    const load = (src: string) => new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
    const [ia, ib] = await Promise.all([load(ua), load(ub)]);
    const w = Math.max(ia.width, ib.width); const h = Math.max(ia.height, ib.height);
    const read = (img: HTMLImageElement) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d')!; x.fillStyle = '#ff00ff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0); return x.getImageData(0, 0, w, h); };
    const da = read(ia); const db = read(ib);
    const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d')!;
    const diff = x.createImageData(w, h);
    let differ = 0;
    for (let i = 0; i < da.data.length; i += 4) {
      const d = Math.abs(da.data[i] - db.data[i]) + Math.abs(da.data[i + 1] - db.data[i + 1]) + Math.abs(da.data[i + 2] - db.data[i + 2]);
      const grey = (da.data[i] + da.data[i + 1] + da.data[i + 2]) / 12 + 160;
      if (d > 60) { differ++; diff.data[i] = 230; diff.data[i + 1] = 30; diff.data[i + 2] = 60; }
      else { diff.data[i] = grey; diff.data[i + 1] = grey; diff.data[i + 2] = grey; }
      diff.data[i + 3] = 255;
    }
    x.putImageData(diff, 0, 0);
    return { ratio: differ / (w * h), png: c.toDataURL('image/png').split(',')[1] };
  }, [toUrl(a), toUrl(b)] as const);
  writeFileSync(out, Buffer.from(res.png, 'base64'));
  return res.ratio;
}

// ── Verdict ──────────────────────────────────────────────────────────────────────────────────

type Level = 'ok' | 'warn' | 'fail';
interface Row { path: string; signedIn: boolean; device: string; wk: Visit; cr: Visit; diff: number; level: Level; reasons: string[] }

function verdict(wk: Visit, cr: Visit, diff: number, signedIn: boolean): { level: Level; reasons: string[] } {
  const fails: string[] = []; const warns: string[] = [];
  // A signed-in page is compared only while both engines hold their session. Chromium losing it is
  // the reference gone (on 2026-12-11 a deploy answered one renewal with 502 and the iPad's Chromium
  // stayed signed out), so the page is not judged; WebKit losing it is a finding.
  if (signedIn && !cr.session) return { level: 'warn', reasons: ['not compared: Chromium had lost its session on this page'] };
  if (signedIn && !wk.session) fails.push('WebKit had lost its session on this page');
  const crErr = new Set([...cr.errors, ...cr.consoleErrors].map(norm));
  if (wk.status >= 400 && cr.status < 400) fails.push(`WebKit got HTTP ${wk.status}, Chromium ${cr.status}`);
  else if (wk.status >= 400) warns.push(`HTTP ${wk.status} in both engines`);
  const onlyWk = wk.errors.filter(e => !crErr.has(norm(e)));
  if (onlyWk.length) fails.push(`script error only in WebKit: ${onlyWk[0]}`);
  if (wk.textLength < 40 && cr.textLength >= 40) fails.push(`blank in WebKit (${wk.textLength} characters of text, Chromium ${cr.textLength})`);
  else if (cr.textLength >= 200 && wk.textLength < cr.textLength * 0.5) fails.push(`WebKit shows ${wk.textLength} characters of text, Chromium ${cr.textLength}`);
  if (wk.finalPath.split('?')[0] !== cr.finalPath.split('?')[0]) fails.push(`WebKit ended on ${wk.finalPath}, Chromium on ${cr.finalPath}`);
  const consoleOnlyWk = wk.consoleErrors.filter(e => !crErr.has(norm(e)));
  if (consoleOnlyWk.length) warns.push(`console error only in WebKit: ${consoleOnlyWk[0]}`);
  if (wk.overflowX > 2 && cr.overflowX <= 2) warns.push(`wider than the screen in WebKit only, by ${wk.overflowX} px`);
  else if (wk.overflowX > 2) warns.push(`wider than the screen in both engines, by ${wk.overflowX} px`);
  const crFailed = new Set(cr.failed.map(norm));
  const failedOnlyWk = wk.failed.filter(f => !crFailed.has(norm(f)));
  if (failedOnlyWk.length) warns.push(`${failedOnlyWk.length} request(s) failed in WebKit only: ${failedOnlyWk.join('; ').slice(0, 300)}`);
  if (diff > DIFF_LIMIT) warns.push(`${(diff * 100).toFixed(1)} % of the picture differs from Chromium`);
  return { level: fails.length ? 'fail' : warns.length ? 'warn' : 'ok', reasons: [...fails, ...warns] };
}

// ── Report ───────────────────────────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const rel = (f: string) => f.slice(OUT.length + 1).replace(/\\/g, '/');

function writeReport(rows: Row[], started: Date): void {
  const count = (l: Level) => rows.filter(r => r.level === l).length;
  const order: Record<Level, number> = { fail: 0, warn: 1, ok: 2 };
  const sorted = [...rows].sort((a, b) => order[a.level] - order[b.level] || a.path.localeCompare(b.path) || a.device.localeCompare(b.device));
  const body = sorted.map(r => `
<tr class="${r.level}"><td><b>${r.level}</b></td><td><a href="${esc(BASE + r.path)}">${esc(r.path)}</a>${r.signedIn ? ' <i>signed in</i>' : ''}</td>
<td>${esc(DEVICES.find(d => d.id === r.device)?.label ?? r.device)}</td><td>${(r.diff * 100).toFixed(1)} %</td>
<td>${r.reasons.map(x => `<div>${esc(x)}</div>`).join('') || '–'}</td>
<td class="shots"><a href="${rel(r.wk.shot)}"><img loading="lazy" src="${rel(r.wk.shot)}" alt="WebKit"></a><a href="${rel(r.cr.shot)}"><img loading="lazy" src="${rel(r.cr.shot)}" alt="Chromium"></a><a href="${rel(r.wk.shot.replace(/-webkit\.png$/, '-diff.png'))}"><img loading="lazy" src="${rel(r.wk.shot.replace(/-webkit\.png$/, '-diff.png'))}" alt="difference"></a></td></tr>`).join('');
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Safari sweep ${esc(BASE)} ${STAMP}</title>
<style>body{font:14px/1.4 system-ui,sans-serif;margin:24px;color:#1d1d1f}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px 8px;vertical-align:top;text-align:left}
tr.fail td:first-child{color:#b3261e}tr.warn td:first-child{color:#8a5a00}tr.ok td:first-child{color:#1e7b34}.shots img{width:150px;max-height:220px;object-fit:cover;object-position:top;border:1px solid #ccc;margin-right:6px}
.sum b{margin-right:18px}i{color:#666}</style></head><body>
<h1>Safari sweep: ${esc(BASE)}</h1>
<p>Started ${started.toISOString()}, ${rows.length} page and device pairs. WebKit (Playwright, the engine of Safari) against Chromium at the same size. The three pictures are WebKit, Chromium and the difference (red).</p>
<p class="sum"><b>fail ${count('fail')}</b><b>warn ${count('warn')}</b><b>ok ${count('ok')}</b></p>
<table><thead><tr><th></th><th>Page</th><th>Device</th><th>Differs</th><th>Findings</th><th>WebKit · Chromium · difference</th></tr></thead><tbody>${body}</tbody></table></body></html>`;
  writeFileSync(join(OUT, 'index.html'), html);
  writeFileSync(join(OUT, 'results.json'), JSON.stringify({ base: BASE, started, rows }, null, 1));
}

// ── Main ─────────────────────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const started = new Date();
  mkdirSync(join(OUT, 'shots'), { recursive: true });
  const pages = await pageList();
  console.log(`Safari sweep of ${BASE}: ${pages.length} pages × ${RUN_DEVICES.map(d => d.id).join(', ')}${SIGNED_IN ? ', signed in too' : ''}`);
  const wkBrowser = await webkit.launch();
  const crBrowser = await chromium.launch();
  // tsx compiles the functions sent into a page with a __name() helper the page does not have
  // (as in ui-compare.ts); without this every comparison throws.
  const diffContext = await crBrowser.newContext();
  await diffContext.addInitScript('window.__name = function (f) { return f; };');
  const diffPage = await diffContext.newPage();
  await diffPage.goto('about:blank');
  const rows: Row[] = [];

  // One worker per device, each with a WebKit and a Chromium context for the signed-out pages and
  // two more, each signed in on its own, for the signed-in ones, so the devices run side by side.
  await Promise.all(RUN_DEVICES.map(async (device) => {
    const out = { wk: await newContext(wkBrowser, device.options), cr: await newContext(crBrowser, device.options) };
    const inn = SIGNED_IN
      ? { wk: await signIn(wkBrowser, `WebKit ${device.id}`, device.options), cr: await signIn(crBrowser, `Chromium ${device.id}`, device.options) }
      : null;
    for (const p of pages) {
      const c = p.signedIn ? inn! : out;
      const base = join(OUT, 'shots', `${p.signedIn ? 'in' : 'out'}${p.path.replace(/[^a-z0-9]+/gi, '_')}-${device.id}`);
      const [first, cr] = await Promise.all([visit(c.wk, p.path, `${base}-webkit.png`), visit(c.cr, p.path, `${base}-chromium.png`)]);
      const compare = (wk: Visit) => pixelDiff(diffPage, wk.shot, cr.shot, `${base}-diff.png`)
        .catch((e) => { console.error(`picture comparison failed for ${p.path}: ${String(e).slice(0, 200)}`); return 1; });
      let wk = first;
      let diff = await compare(wk);
      let { level, reasons } = verdict(wk, cr, diff, p.signedIn);
      // A failure is visited once more in WebKit alone. Under the load of six browsers a page has
      // been caught mid-paint (a blank picture over text that was there); one that passes the second
      // time is named as unsteady, not broken, and keeps the first visit's finding in the report.
      if (level === 'fail') {
        const again = await visit(c.wk, p.path, `${base}-webkit.png`);
        const diff2 = await compare(again);
        const second = verdict(again, cr, diff2, p.signedIn);
        if (second.level !== 'fail') {
          wk = again; diff = diff2;
          level = 'warn';
          reasons = [`failed on the first visit, passed on the second: ${reasons[0]}`, ...second.reasons];
        } else {
          reasons = [...reasons, 'failed on a second visit as well'];
        }
      }
      rows.push({ path: p.path, signedIn: p.signedIn, device: device.id, wk, cr, diff, level, reasons });
      console.log(`${level.padEnd(4)} ${device.id.padEnd(6)} ${p.signedIn ? 'in ' : 'out'} ${p.path}${reasons.length ? `  ${reasons[0]}` : ''}`);
    }
    await Promise.all([out.wk.close(), out.cr.close(), inn?.wk.close(), inn?.cr.close()]);
  }));

  await Promise.all([wkBrowser.close(), crBrowser.close()]);
  writeReport(rows, started);
  const fails = rows.filter(r => r.level === 'fail').length;
  console.log(`\n${fails} fail, ${rows.filter(r => r.level === 'warn').length} warn, ${rows.filter(r => r.level === 'ok').length} ok`);
  console.log(`Report: ${join(OUT, 'index.html')}`);
  process.exitCode = fails ? 1 : 0;
}

main().catch((e) => { console.error(e); process.exitCode = 2; });
