/**
 * @file test/helpers/harness.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one test harness for E2E suites: test(), assert(), json(), expectRefusal() and
 *   finish(). A new suite imports these instead of writing its own copies.
 *
 *   WHY (report of 2026-11-15, 2.5 and 5.2). 685 of 710 suites carried their own test() function,
 *   452 of them character for character the same, and 47 carried their own retry on 429. A rule
 *   that should hold for every suite (a skip is not a pass, a refusal names its code) then had 685
 *   places to be written in, and was written in few. scripts/check-suite-hygiene.ts counts the
 *   suites that still define their own test(), and the count may only fall.
 *
 *   OUTPUT. The runner reads the last `N passed, M failed, K skipped` line (scripts/lib/e2e-results.ts
 *   parseResults) and the `❌` lines for the GitHub annotations, so finish() prints exactly that.
 *
 *   A REFUSAL NAMES ITS CODE (5.4). `expectRefusal(res, 403, 'FORBIDDEN')` holds the status AND the
 *   error code. A check on the status alone also passes on the 403 of an unrelated rule, and a check
 *   on the code alone (`body.error?.code !== 'X'`) passes on a 500.
 * @structure BASE · test() · limitEachTest() · onTestFailure() · countFailure() · countSkip() · counts() ·
 *   skip (re-export) · assert() · json() · jsonAt() · expectRefusal() · nowClearOfCronMark() ·
 *   finishWhenIdle() · finish()
 * @usage
 *   import { assert, expectRefusal, finish, json, test } from './helpers/harness.js';
 *   await test('a stranger is refused', async () => {
 *     const r = await json('/v1/memory/x', { headers: { Authorization: `Bearer ${stranger}` } });
 *     expectRefusal(r, 403, 'FORBIDDEN');
 *   });
 *   finish();
 * @version-history
 *   v1.3.0 -- 2026-12-25 -- What the suites with a test() of their own still needed: a time limit per test, a hook after a
 *     failure, counts from outside a test, json() for a node of the suite's own, and an empty answer that is not null.
 *   v1.2.0 -- 2026-12-15 -- nowClearOfCronMark: a timed wait starts clear of a server job's cron mark.
 *   v1.1.0 -- 2026-12-13 -- expectHiddenFromOther: a second principal's refused read answered as missing.
 *   v1.0.0 -- 2026-11-15 -- Initial (report of 2026-11-15, 5.2 and 5.4).
 */
import { isSkip } from './skip.js';

export { skip } from './skip.js';

/** The node under test, as the runner names it. */
export const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;
let skipped = 0;
let limitMs = 0;
const failureHooks: Array<() => void> = [];

/** Fail each test of this suite that runs longer than `ms`. Call it once, before the first test. */
export function limitEachTest(ms: number): void {
    limitMs = ms;
}

/** Run `hook` after each failed test: a suite prints there what its own node logged. */
export function onTestFailure(hook: () => void): void {
    failureHooks.push(hook);
}

async function withinLimit(fn: () => Promise<void> | void): Promise<void> {
    if (!limitMs) return fn();
    let timer: NodeJS.Timeout | undefined;
    try {
        await Promise.race([fn(), new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`TIMEOUT after ${limitMs / 1000}s`)), limitMs);
        })]);
    } finally {
        clearTimeout(timer);
    }
}

/** What went wrong, with the cause fetch() hides behind "fetch failed". */
function reason(err: unknown): string {
    const e = err as (Error & { cause?: { code?: string; message?: string } }) | undefined;
    const cause = e?.cause ? ` (${e.cause.code ?? e.cause.message ?? String(e.cause)})` : '';
    return `${e?.message ?? String(err)}${cause}`;
}

/**
 * Run one test: a thrown error fails it, skip() skips it, anything else passes it. E2E_STACKS=1
 * prints the stack of a failure too.
 */
export async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
    try {
        await withinLimit(fn);
        passed++;
        console.log(`  ✅ ${name}`);
    } catch (err) {
        if (isSkip(err)) {
            skipped++;
            console.log(`  ⏭ ${name}: ${err.message}`);
            return;
        }
        failed++;
        console.error(`  ❌ ${name}: ${reason(err)}`);
        if (process.env.E2E_STACKS === '1') console.error((err as Error)?.stack);
        for (const hook of failureHooks) hook();
    }
}

/** Count a failure outside a test: the setup threw, or the suite stopped. The caller prints what. */
export function countFailure(): void {
    failed++;
}

/** Count a skip outside a test: a whole part of the suite that cannot run here. The caller prints why. */
export function countSkip(): void {
    skipped++;
}

/** The numbers so far, for a suite that prints its node's log when something failed. */
export function counts(): { passed: number; failed: number; skipped: number } {
    return { passed, failed, skipped };
}

export function assert(cond: unknown, msg: string): asserts cond {
    if (!cond) throw new Error(msg);
}

export interface JsonResponse<T = any> { status: number; body: T; headers: Headers; /** The answer as it came. */ text: string }

export type JsonOptions = RequestInit & { retry429?: boolean };

/** How many times a 429 is waited out before it is returned to the test. */
const MAX_429_RETRIES = 5;

/**
 * A request to the node under test, with a JSON body read back when there is one. A 429 is waited
 * out by its Retry-After (at most five times, at most 10 s each), because a rate limit a suite trips
 * by running fast is not what the suite is asking about; a suite that asks about the limit passes
 * `{ retry429: false }`. An empty answer reads as `{ _raw: '' }`, so a check on `body.error` never throws.
 */
export function json<T = any>(path: string, opts: JsonOptions = {}): Promise<JsonResponse<T>> {
    return request<T>(BASE, path, opts);
}

/** json() for a node the suite started itself: `const json = jsonAt(BASE);`. */
export function jsonAt(base: string): typeof json {
    return (path, opts = {}) => request(base, path, opts);
}

async function request<T>(base: string, path: string, opts: JsonOptions): Promise<JsonResponse<T>> {
    const { retry429 = true, ...init } = opts;
    const url = /^https?:\/\//.test(path) ? path : `${base}${path}`;
    for (let attempt = 0; ; attempt++) {
        const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers as Record<string, string> | undefined) } });
        if (res.status === 429 && retry429 && attempt < MAX_429_RETRIES) {
            const wait = Math.min(10, Math.max(1, Number(res.headers.get('retry-after')) || 1));
            await res.arrayBuffer().catch(() => undefined);
            await new Promise(r => setTimeout(r, wait * 1000));
            continue;
        }
        const text = await res.text();
        let body: any;
        try { body = text ? JSON.parse(text) : { _raw: '' }; } catch { body = { _raw: text }; }
        return { status: res.status, body: body as T, headers: res.headers, text };
    }
}

/**
 * Hold a refusal to its status and, when given, its error code (`body.error.code`, or `body.code`
 * for the routes that answer flat). Throws with what came back, so the failure line says it.
 */
export function expectRefusal(res: { status: number; body: any }, status: number, code?: string): void {
    const got = res.body?.error?.code ?? res.body?.code;
    if (res.status !== status || (code !== undefined && got !== code)) {
        throw new Error(`expected ${status}${code ? ` ${code}` : ''}, got ${res.status}${got ? ` ${got}` : ''}: ${JSON.stringify(res.body).slice(0, 300)}`);
    }
}

/**
 * Hold a memory write to the answer of what it did: 201 for a new record and 200 for a write over a record
 * that stands. A new record is created and updated at the same moment; its version is 1, or a later one
 * when a deleted record held the key. A helper that writes both ways cannot name one status, and a pair
 * of statuses hides a change from one to the other.
 */
export function expectStored(res: { status: number; body: any }, what: string): void {
    const d = res.body?.data;
    const isNew = d?.version === 1 || (d?.version > 1 && d.created_at === d.updated_at);
    if (typeof d?.version !== 'number' || res.status !== (isNew ? 201 : 200)) {
        throw new Error(`${what}: expected 201 for a new record or 200 for a write over one, got ${res.status}: ${JSON.stringify(res.body?.error ?? d)?.slice(0, 300)}`);
    }
}

/**
 * Hold a SECOND principal's refused read to the answer of a missing record: 404, so the refusal tells
 * it nothing of whether the record exists (memory reads since 2026-12-11, GET /v1/pub, file references).
 * Use it only for a refusal of another principal; a plain 404 also means "not there", so
 * check:denial-coverage counts this helper as a second-principal refusal and a bare 404 as nothing.
 */
export function expectHiddenFromOther(res: { status: number }, what: string): void {
    if (res.status !== 404) throw new Error(`${what}: expected the 404 of a missing record, got ${res.status}`);
}

/**
 * The time now, once it is clear of a server job that runs on every `everyMs` mark (a cron of
 * `*\/10 * * * *` is 600 000): within `marginMs` of the next mark it waits until a few seconds past it.
 * A test that waits for a time to pass must not let such a job act inside its wait (the consent expiry
 * job marked a row expired in the nightly of 2026-12-15).
 */
export async function nowClearOfCronMark(everyMs: number, marginMs = 8000): Promise<number> {
    const toMark = everyMs - (Date.now() % everyMs);
    if (toMark < marginMs) await new Promise(r => setTimeout(r, toMark + 3000));
    return Date.now();
}

/**
 * finish() for a suite that started processes of its own and only signalled them: a red run exits at once, a green
 * one ends when the last of them has, so its port and its database are free for the next suite.
 */
export function finishWhenIdle(): void {
    if (failed > 0) finish();
    console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped`);
}

/** Print the line the runner reads and exit: 1 when a test failed. */
export function finish(): never {
    console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped`);
    process.exit(failed > 0 ? 1 : 0);
}
