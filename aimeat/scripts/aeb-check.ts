/**
 * @file aeb-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The machine half of an AEB proof run: `pnpm aeb:check <pack> --arm A|B --file <app.html>`.
 *   It publishes one built app to a test node, then checks it the same way for both arms, with no
 *   person and no AI in the loop: (1) the publish answer (a refusal, and the node's own hint when
 *   the app does by hand what a library does), (2) the page's source against the test set's
 *   `static` rules, (3) the page in a headless browser: no console error, every `AIMEAT.x.y(` call
 *   in the source is a function on the loaded page, and the test set's steps in order.
 *
 *   The test set is tools/aeb/specs/<pack>-smoke.checks.json (or <pack>.checks.json), written
 *   beside the spec and the checklist. A step is one of: expect (a JavaScript expression that
 *   must be truthy), click, fill, press, wait, reload. Until 2026-12-19 a proof was checked by a
 *   person driving a browser against the checklist, which is why 4 of 63 libraries had one.
 *
 *   The node is the session's sandbox (pnpm sandbox): its owner token publishes the app and its
 *   owner password signs the browser in when the test set asks for a signed-in person. Both are
 *   read from aimeat/.sandbox.json and printed nowhere.
 * @usage cd aimeat && pnpm aeb:check aimeat-print --arm B --file tools/aeb/runs/aimeat-print/app-B.html
 *   Writes tools/aeb/runs/<pack>/result-<arm>.json and prints one line per check. Exit 0 = passed.
 * @structure parseArgs · readChecks · publish · callPaths · runBrowser · main
 * @version-history
 *   v1.0.2 — 2026-12-20 — The namespace a test set names is escaped for every regular-expression
 *     character, not only the dot and the dollar sign (CodeQL js/incomplete-sanitization).
 *   v1.0.1 — 2026-12-19 — The sign-in is one request to the node from a page of its own origin: the
 *     first form looked for a session in localStorage, which the node does not keep there, so every
 *     set with a signed-in person timed out. Comments are removed before the calls are listed.
 *   v1.0.0 — 2026-12-19 — Initial.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from '@playwright/test';

const __dirname = dirname(fileURLToPath(import.meta.url));
const AIMEAT_DIR = resolve(__dirname, '..');
const AEB = resolve(AIMEAT_DIR, 'tools/aeb');

interface Step {
  expect?: string; what?: string; click?: string; fill?: string; value?: string;
  /** `hold` keeps the key down that many milliseconds: a game reads its keys once per frame. */
  press?: string; hold?: number; wait?: number; reload?: boolean;
}
interface Checks {
  pack: string; signIn?: boolean;
  /** The app's file name, when the task fixes it (a library that reads the name from the page). */
  filename?: string;
  static?: { loads?: string[]; calls?: string[]; never?: string[] };
  steps?: Step[];
}
interface Line { check: string; pass: boolean; detail?: string }

function parseArgs(argv: string[]) {
  const pos: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) { flags[argv[i].slice(2)] = argv[i + 1] ?? ''; i++; }
    else pos.push(argv[i]);
  }
  return { pack: pos[0], arm: (flags.arm || 'B').toUpperCase(), file: flags.file, out: flags.out };
}

function readChecks(pack: string): { checks: Checks; testSet: string } {
  for (const id of [`${pack}-smoke`, pack]) {
    const path = resolve(AEB, `specs/${id}.checks.json`);
    if (existsSync(path)) return { checks: JSON.parse(readFileSync(path, 'utf8')) as Checks, testSet: id };
  }
  throw new Error(`no test set: tools/aeb/specs/${pack}-smoke.checks.json`);
}

interface Sandbox { baseUrl: string; webUrl: string; owners: Array<{ name: string; password: string; token: string }> }

function readSandbox(): Sandbox {
  const path = resolve(AIMEAT_DIR, '.sandbox.json');
  if (!existsSync(path)) throw new Error('no aimeat/.sandbox.json: start the sandbox with `pnpm sandbox`');
  return JSON.parse(readFileSync(path, 'utf8')) as Sandbox;
}

/** Inline scripts of a page, which is where an app's own code is. */
function codeOf(html: string): string {
  return [...html.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');
}

/** Every `AIMEAT.a.b(` path the code calls, each once. */
function callPaths(source: string): string[] {
  // Comments go first: "AIMEAT.i18n (the page language)" in a comment is prose, and it was read
  // as a call of a function named i18n. A `//` after a colon or a quote is an address in a string.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  return [...new Set([...code.matchAll(/\bAIMEAT((?:\.[A-Za-z_$][\w$]*)+)\s*\(/g)].map((m) => 'AIMEAT' + m[1]))];
}

async function publish(sb: Sandbox, filename: string, html: string): Promise<{ status: number; code: string | null; message: string; hints: Array<{ pitfall: string; message: string }> }> {
  // An earlier run's app of the same name goes first: a second version of an app is refused until
  // the app has its design spec and data map (APP_OWES_ITEMS), which a proof app never gets.
  await fetch(`${sb.baseUrl}/v1/apps/${encodeURIComponent(filename)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${sb.owners[0].token}` } }).catch(() => null);
  const res = await fetch(`${sb.baseUrl}/v1/apps`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sb.owners[0].token}` },
    body: JSON.stringify({
      filename, mime_type: 'text/html', content: Buffer.from(html, 'utf8').toString('base64'),
      name: filename.replace(/\.html$/, '').replace(/-/g, ' '), description: 'An AEB proof run app. Built by a test, safe to delete.',
    }),
  });
  const body = await res.json().catch(() => ({})) as { error?: { code?: string; message?: string }; data?: { app_hints?: Array<{ pitfall: string; message: string }> } };
  return { status: res.status, code: body.error?.code ?? null, message: body.error?.message ?? '', hints: body.data?.app_hints ?? [] };
}

async function signIn(page: Page, sb: Sandbox): Promise<void> {
  // The node's session is two cookies (the refresh cookie and its hint), which POST /v1/ghii/login
  // sets. The request is made from a page of the node's own origin, so the browser keeps them, and
  // the auth library on the app's page then finds the session the way it does for a returning person.
  await page.goto(`${sb.webUrl}/v1/build`, { waitUntil: 'domcontentloaded' });
  const status = await page.evaluate(async (body) => {
    const res = await fetch('/v1/ghii/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) });
    return res.status;
  }, { username: sb.owners[0].name, password: sb.owners[0].password });
  if (status !== 200) throw new Error(`the sandbox sign-in answered ${status}: run \`pnpm sandbox\` for fresh accounts`);
}

async function runBrowser(sb: Sandbox, checks: Checks, filename: string, html: string): Promise<Line[]> {
  const lines: Line[] = [];
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    if (checks.signIn) await signIn(page, sb);
    const errors: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
    page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 300)));
    await page.goto(`${sb.webUrl}/v1/apps/${sb.owners[0].name}/${filename}?mode=inline`, { waitUntil: 'load' });
    await page.waitForTimeout(3500);

    // Every call the page's code makes must be a function on the loaded page.
    const paths = callPaths(codeOf(html));
    const missing = await page.evaluate((list) => list.filter((p) => {
      let at: unknown = window as unknown;
      for (const step of p.split('.')) at = at == null ? undefined : (at as Record<string, unknown>)[step];
      return typeof at !== 'function';
    }), paths);
    lines.push({ check: `every AIMEAT call in the page is a real function (${paths.length} calls)`, pass: missing.length === 0, detail: missing.join(', ') });

    for (const [i, step] of (checks.steps ?? []).entries()) {
      const name = `step ${i + 1}`;
      try {
        if (step.expect) {
          const ok = await page.evaluate((src) => { try { return !!(0, eval)(src); } catch (e) { return 'ERROR ' + (e as Error).message; } }, step.expect);
          lines.push({ check: `${name}: ${step.what ?? step.expect}`, pass: ok === true, detail: ok === true ? undefined : (typeof ok === 'string' ? ok : step.expect) });
        } else if (step.click) { await page.locator(step.click).first().click({ timeout: 5000 }); }
        else if (step.fill) { await page.locator(step.fill).first().fill(step.value ?? '', { timeout: 5000 }); }
        else if (step.press && step.hold) { await page.keyboard.down(step.press); await page.waitForTimeout(Math.min(step.hold, 2000)); await page.keyboard.up(step.press); }
        else if (step.press) { await page.keyboard.press(step.press); }
        else if (step.wait) { await page.waitForTimeout(Math.min(step.wait, 3000)); }
        else if (step.reload) { await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(3500); }
      } catch (e) {
        lines.push({ check: `${name}: ${step.click ?? step.fill ?? step.press ?? 'action'}`, pass: false, detail: String((e as Error).message).split('\n')[0].slice(0, 200) });
      }
    }
    // The browser itself logs every answer of 401, 404 or 409 as an error line, also when the app
    // handles it as it should (a save that meets a newer version is 409, a record that is not there
    // yet is 404, a read before sign-in is 401). Those lines are not the app's errors; an uncaught
    // exception and the app's own console.error are.
    const own = errors.filter((e) => !/^Failed to load resource: the server responded with a status of (401|404|409)\b/.test(e));
    lines.push({ check: 'no console error while the page worked', pass: own.length === 0, detail: own.slice(0, 4).join(' | ') });
  } finally {
    await browser.close();
  }
  return lines;
}

async function main(): Promise<void> {
  const { pack, arm, file, out } = parseArgs(process.argv.slice(2));
  if (!pack || !file) { console.error('Usage: pnpm aeb:check <pack> --arm A|B --file <app.html>'); process.exit(2); }
  const { checks, testSet } = readChecks(pack);
  const sb = readSandbox();
  const html = readFileSync(resolve(file), 'utf8');
  const filename = checks.filename ?? `proof-${pack.replace(/^aimeat-/, '')}-${arm.toLowerCase()}.html`;
  const lines: Line[] = [];

  const pub = await publish(sb, filename, html);
  lines.push({ check: 'the app publishes', pass: pub.status === 201 || pub.status === 200, detail: pub.code ? `${pub.status} ${pub.code}: ${pub.message.slice(0, 240)}` : undefined });
  const byHand = pub.hints.filter((h) => h.pitfall === 'hand-rolled');
  lines.push({ check: 'the node names nothing the app does by hand', pass: byHand.length === 0, detail: byHand.map((h) => h.message.slice(0, 260)).join(' | ') });

  const code = codeOf(html);
  for (const s of checks.static?.loads ?? []) lines.push({ check: `the page loads ${s}`, pass: html.includes(s) });
  // A builder may keep the library in a variable (`const md = AIMEAT.md; md.render(...)`), so the
  // namespace named anywhere in the code counts; the steps prove that the call did its job.
  for (const p of checks.static?.calls ?? []) {
    const space = p.replace(/\.$/, '');
    lines.push({ check: `the code uses ${space}`, pass: callPaths(code).some((c) => c.startsWith(space + '.') || c === space) || new RegExp(`\\b${space.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(code) });
  }
  for (const s of checks.static?.never ?? []) lines.push({ check: `the code never has ${s}`, pass: !code.includes(s) });

  if (pub.status === 201 || pub.status === 200) lines.push(...await runBrowser(sb, checks, filename, html));
  else lines.push({ check: 'the page in a browser', pass: false, detail: 'not run: the publish was refused' });

  const passed = lines.filter((l) => l.pass).length;
  const result = {
    pack, arm, testSet, filename, bytes: Buffer.byteLength(html, 'utf8'), passed, of: lines.length, pass: passed === lines.length,
    hints: pub.hints.map((h) => h.pitfall), lines,
  };
  const outPath = resolve(out ?? resolve(AEB, `runs/${pack}/result-${arm}.json`));
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, Buffer.from(JSON.stringify(result, null, 2), 'utf8'));
  for (const l of lines) console.log(`${l.pass ? '✓' : '✗'} ${l.check}${l.pass || !l.detail ? '' : '  → ' + l.detail}`);
  console.log(`${pack} arm ${arm}: ${passed} of ${lines.length} checks passed (${result.bytes} bytes) → ${outPath}`);
  process.exit(result.pass ? 0 : 1);
}

main().catch((e) => { console.error('✗ aeb:check failed:', (e as Error).message); process.exit(2); });
