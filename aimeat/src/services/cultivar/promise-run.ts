/**
 * @file src/services/cultivar/promise-run.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Runs a part's promises on one text and answers what held. This is how the node
 *   COMPUTES that a version keeps the promises of the one before it, and that an app's changed
 *   copy still does what the part promises: nobody's word is taken for it.
 *
 *   The run happens in the node's headless browser, on the page promise-page.ts describes: no
 *   origin of the node, no storage, no connection. The page's route answers every request: its own
 *   files, the node libraries the part's card names, and nothing else, so a promise script cannot
 *   send the text under test anywhere (the text may be another account's copy). One run holds
 *   one node-wide headless slot, shared with the screenshots and the Design Book's bench, and the
 *   browser is closed at the deadline whatever the page does, so a promise that never returns
 *   costs one slot for that long and no more.
 *
 *   A NODE WITH NO BROWSER ANSWERS WITH WORDS: `ran: false` and the reason. A run that did not
 *   happen is never a run that passed, and nothing is offered to other people on it.
 * @structure runPromises(config, input, opts?) → PromiseRun · summarise(run, label) · PromiseRun · PromiseResult
 * @usage
 *   const run = await runPromises(config, { text, script, fixtures, libs, label, promisesHash });
 *   if (run.ran) console.log(summarise(run, label));
 * @version-history
 *   v1.1.0 — 2026-12-04 — A result may be `unjudged` (the harness's cannotJudge). summarise counts
 *     it neither as passed nor in `of`, and names it, so a promise about the machine never makes a
 *     version stand as failed on a node whose machine cannot show it.
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import { withHeadlessContext, NO_HEADLESS_BROWSER, HeadlessDeadlineError, type HeadlessBrowser } from '../screenshot-capture.js';
import { takeHeadlessSlot, HEADLESS_BUSY_MESSAGE } from '../headless/slots.js';
import type { HeadlessRoutable } from '../headless/network.js';
import { BENCH_ORIGIN, benchResources, HARNESS_LIMITS, LIB_PATH_RE } from './promise-page.js';

/** How long one run may take: the launch, the page load and every promise. */
export const PROMISE_RUN_DEADLINE_MS = 90_000;
const PAGE_TIMEOUT_MS = 30_000;

/** `unjudged` is a promise this machine could not judge (the harness's cannotJudge): neither kept nor broken. */
export interface PromiseResult { name: string; since: number; ok: boolean; note: string; unjudged?: true }

/** One run of a part's promises on one text. */
export interface PromiseRun {
  ran: boolean;
  /** Why it did not run, in words a person can act on. */
  reason?: string;
  at: string;
  /** Which promise script ran: the name of its text, as a version's is. */
  promises_hash: string;
  results?: PromiseResult[];
  /** Errors the page reported outside any promise: a part that did not load, a rejection nobody caught. */
  page_errors?: string[];
  ms?: number;
}

export interface PromiseRunInput {
  text: string;
  script: string;
  fixtures: Record<string, string>;
  libs: string[];
  /** The number of the version under test, or 0 for a text that is no stored version. */
  label: number;
  promisesHash: string;
}

/** The slice of the Playwright page this module drives; playwright-core stays lazily imported. */
interface RunPage extends HeadlessRoutable {
  goto(u: string, o: unknown): Promise<unknown>;
  evaluate<T>(fn: string): Promise<T>;
  close(): Promise<void>;
}

/**
 * The origin the page names the node's libraries by: the node's public address. The headless guard
 * knows that origin as the node's own and fetches from the node's loopback itself, so this module
 * builds no loopback address. A node whose base URL does not parse serves the page no library, and
 * a part that needs one then fails its promises with the browser's own words.
 */
function nodeOrigin(config: Pick<AimeatConfig, 'baseUrl'>): string {
  return URL.canParse(config.baseUrl) ? new URL(config.baseUrl).origin : 'https://node.invalid';
}

/** Run the promises. Never throws for something the page did: every failure is an answer. */
export async function runPromises(
  config: AimeatConfig, input: PromiseRunInput,
  opts: { deadlineMs?: number; launch?: () => Promise<HeadlessBrowser | null> } = {},
): Promise<PromiseRun> {
  const at = new Date().toISOString();
  const base = { at, promises_hash: input.promisesHash };
  const slot = takeHeadlessSlot(config);
  if (!slot) return { ran: false, reason: HEADLESS_BUSY_MESSAGE, ...base };
  const started = Date.now();
  try {
    const files = benchResources({ ...input, nodeOrigin: nodeOrigin(config) });
    // The exact addresses of the node libraries this part names; no other address of the node is reachable.
    const libs = new Set(input.libs.filter((p) => LIB_PATH_RE.test(p)).map((p) => `${nodeOrigin(config)}${p}`));
    const answer = await withHeadlessContext(config, { width: 1280, height: 900 }, async (ctx) => {
      const page = await ctx.newPage() as RunPage;
      try {
        // EVERY request of the page is answered here. Its own resources come from memory; a node
        // library the part's card names falls back to the context's guard, which fetches it from
        // the node's loopback with no credential; anything else is refused, a navigation included.
        // The promise script is the part author's and the text may be another account's copy, so
        // the page gets no address to send that text to, not even a public one.
        await page.route('**/*', async (route) => {
          const raw = route.request().url();
          const url = URL.canParse(raw) ? new URL(raw) : null;
          const get = route.request().method().toUpperCase() === 'GET';
          if (url && get && url.origin === BENCH_ORIGIN) {
            const file = files.get(url.pathname);
            if (file) {
              await route.fulfill({ status: 200, headers: { 'content-type': file.contentType, ...(file.headers ?? {}) }, body: file.body });
              return;
            }
          }
          if (url && get && libs.has(url.href)) { await route.fallback(); return; }
          await route.abort('blockedbyclient');
        });
        await page.goto(`${BENCH_ORIGIN}/run`, { waitUntil: 'load', timeout: PAGE_TIMEOUT_MS });
        return await page.evaluate<{ results: PromiseResult[]; errors: string[] }>('window.__cultivarRun()');
      } finally {
        await page.close();
      }
    }, { deadlineMs: opts.deadlineMs ?? PROMISE_RUN_DEADLINE_MS, ...(opts.launch ? { launch: opts.launch } : {}) });
    if (answer === null) return { ran: false, reason: NO_HEADLESS_BROWSER, ...base };
    const results = (Array.isArray(answer.results) ? answer.results : []).slice(0, HARNESS_LIMITS.promises).map((r) => ({
      name: String(r.name).slice(0, HARNESS_LIMITS.nameChars),
      since: Number.isInteger(r.since) && r.since >= 1 ? r.since : 1,
      ok: r.ok === true,
      note: String(r.note ?? '').slice(0, HARNESS_LIMITS.noteChars),
      // Only a promise that did not pass can be unjudged: a pass was judged.
      ...(r.unjudged === true && r.ok !== true ? { unjudged: true as const } : {}),
    }));
    const pageErrors = (Array.isArray(answer.errors) ? answer.errors : []).slice(0, 10).map((e) => String(e).slice(0, HARNESS_LIMITS.noteChars));
    if (results.length === 0) {
      return {
        ran: false, ...base,
        reason: 'The promise script registered no promise. A promise is one call of promise(since, name, fn).'
          + (pageErrors.length ? ` The page reported: ${pageErrors[0]}` : ''),
      };
    }
    return { ran: true, ...base, results, ...(pageErrors.length ? { page_errors: pageErrors } : {}), ms: Date.now() - started };
  } catch (err) {
    const why = err instanceof HeadlessDeadlineError
      ? `The promises did not finish within ${Math.round(err.deadlineMs / 1000)} seconds, so the browser was closed. A promise that never returns stops the whole run.`
      : `The browser started but the run failed: ${(err as Error)?.message ?? 'unknown error'}.`;
    return { ran: false, reason: why, ...base };
  } finally {
    slot.release();
  }
}

/** `of` counts the promises this machine could judge; `unjudged` names the others with their reason. */
export interface PromiseCount { passed: number; of: number; failed: string[]; unjudged: string[] }

/**
 * Of the promises that hold from version `upTo` or earlier, how many held in this run. A promise
 * the machine could not judge is in neither count, so it never makes a version stand as failed.
 */
export function summarise(run: PromiseRun | undefined, upTo: number): PromiseCount | null {
  if (!run?.ran || !run.results) return null;
  const mine = run.results.filter((r) => r.since <= upTo);
  const judged = mine.filter((r) => !r.unjudged);
  return {
    passed: judged.filter((r) => r.ok).length, of: judged.length,
    failed: judged.filter((r) => !r.ok).map((r) => r.name),
    unjudged: mine.filter((r) => r.unjudged).map((r) => (r.note ? `${r.name} (${r.note})` : r.name)),
  };
}
