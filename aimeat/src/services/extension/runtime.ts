/**
 * @file src/services/extension/runtime.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description QuickJS WASM Sandbox Runtime for AIMEAT Extension Actions.
 *   Executes user-provided extension scripts in a sandboxed QuickJS engine
 *   compiled to WASM via `quickjs-emscripten`. The sandbox has NO access to
 *   Node.js globals (process, require, Buffer, etc.) -- only a controlled
 *   `ctx` API proxy.
 *
 *   This file builds the guest program and the host functions of one run, and owns its deadlines. The
 *   engine itself runs in a worker thread: sandbox-thread.ts (the node's side) and
 *   sandbox-thread-entry.ts (the thread's side).
 * @structure transformScript · buildSandboxScript · isEngineAbort · executeExtensionAction(script, ctx, input, limits, opts?) ·
 *   hostFetch(ctx, limits, teardown, signal) · hostFunctions(ctx, fetchForGuest)
 * @version-history
 *   2026-12-28 — An argument that is not a string becomes one in the guest, before the bridge weighs it; a
 *     fetch is told when the sandbox has its answer, and holds its slot until then (security review portion 86).
 *   2026-12-26 — transformScript reads a comment as a comment: the statement end it adds is on a line of
 *     its own, and `export default` named in a comment or a string is not rewritten.
 *   2026-12-26 — ctx.person: its guest object and host functions come from person-bridge.ts.
 *   2026-12-22 — The engine runs in a thread of its own, so guest code no longer holds the node's event
 *     loop, and a run past its time limit ends also inside a built-in call the engine cannot interrupt.
 *     runInSandbox became sandbox-thread-entry.ts; its host functions are the table hostFunctions().
 *   2026-12-22 — A run whose WASM memory grows during a guest job tears down clean: the library's
 *     second, undisposed context is not created.
 *   2026-12-18 — Every host call, the log included, goes through registerAsyncHostFn, which moved to
 *     host-bridge.ts by pure extraction with GUEST_CALL_NAMES and registerLogFn: one run's calls share a
 *     byte gate on what they copy out of the sandbox (F-54b5ef2397), the run's stop ends a call still in
 *     progress and the nested run ctx.buy or ctx.ai.fn starts (F-72efb1473b), and ctx.log lines have a
 *     budget and a size (F-ecca487478, F-0f35dec821).
 *   2026-12-14 — `ctx.workspace.createWorkspace` and `addSpace` on two host functions, bridged only
 *     when the capability carries them (services/extension/internal/workspace.ts).
 *   2026-12-12 — `ctx.ai.fn(ref, input, opts)` on the `__ai_fn` host function: an AI function by name (AI functions phase 2).
 *   2026-11-09 — `ctx.changed(opts)` on the `__changed` host function.
 *   2026-10-18 — `ctx.ai.result(jobId)` on the `__ai_result` host function, beside `ctx.ai.start`.
 *   2026-10-16 — Every run has a wall-clock deadline (extensionWallClockMs: limits.wallClockMs, or
 *     twelve times the CPU limit, at least a minute). The run rejects with EXTENSION_RUN_TIMED_OUT and
 *     the sandbox is torn down, also when the guest awaits a promise that never settles; the CPU
 *     limit alone stopped a busy loop only, and a waiting run held the scheduler's slot for ever
 *     (QA audit S7-02).
 *   v2.16.0 — 2026-10-13 — `ctx.calendar`, seven host calls (services/extension-calendar.ts).
 *   v2.15.0 — 2026-10-13 — `ctx.workspace.readRow`, one host call (services/extension-workspace-rows.ts).
 *   v2.14.0 — 2026-10-09 — `ctx.workspace.archiveRecords`, one host call (services/extension-workspace.ts).
 *   v2.13.0 — 2026-10-08 — `ctx.workspace.appendRows` and `readRows`, one host call each
 *     (services/extension-workspace.ts).
 *   v2.12.0 — 2026-10-06 — `ctx.workspace.publishRecords` and `deleteRecords`, one host call each
 *     whatever the record count (services/extension-workspace.ts).
 *   v2.11.0 — 2026-10-05 — The prelude builds ctx first, takes every `__*` host function into a local
 *     binding and deletes it from the global object, and only then evaluates the author's code. That
 *     code ran first before, and could call `__fetch`, `__email` or `__ext_buy` directly, past what
 *     the package approval showed (secaudit 2026-10, PKG-3).
 *   v2.10.0 — 2026-09-28 — System 2 plan, V6: executeExtensionAction takes an optional
 *     `opts.signal`. On abort the run rejects at once with `Extension run aborted`
 *     (EXTENSION_RUN_ABORTED), in-flight host calls are aborted through the fetch bridge's signal,
 *     the interrupt handler stops the guest, and the teardown finishes behind the rejection. The
 *     sandbox body moved into runInSandbox unchanged apart from the signal; a run without a signal
 *     behaves as before.
 *   v2.9.0 — 2026-09-13 — The bridge REFUSES an undefined or null argument to any host call, naming
 *     the ctx method and the position, instead of reading it with getString() as the string
 *     "undefined". A script that forgot `input.key` wrote a real file under that name and returned
 *     normally, which scheduled and workflow runs record as success. The datapackage and workspace
 *     wrappers pass required strings raw so the check can see them; an omitted wallet.consume reason
 *     and datapackage.fail message still arrive as ''.
 *   v2.8.0 — 2026-09-06 — The `__fetch` bridge calls ctx.fetch instead of running its own safeFetch
 *     and its own body decoder. Those forty lines were a second implementation of a capability the
 *     builder already owned, which made buildExtensionCtx's fetch dead code — and the two had
 *     drifted: this copy threw on a charset it could not name where the builder falls back with a
 *     warning, and it never honoured `strictCharset`. It also could not have resolved the owner's
 *     vault, so {{secret:NAME}} would have had to be implemented twice, once for a road nothing
 *     calls. What the copy really existed for is now a host-only third argument: the run's deadline
 *     (min(timeout_ms, 30s)) and the teardown signal, which the guest cannot supply because the
 *     bridge crosses JSON.
 *   v2.7.0 — 2026-09-05 — `ctx.workspace`: an organism workspace, as the CALLER, through the same
 *     functions aimeat_workspace_read/_write/_publish run (services/extension-workspace.ts builds
 *     it; a road attaches it only when the manifest declares `workspace:` and a real caller is
 *     present). Five host functions, each counted against maxApiCalls like a fetch. A script that
 *     gated a shared claims board could reach its own `ext:` namespace and the internet and not the
 *     workspace its members share.
 *   v2.6.0 — 2026-08-31 — The CONTRACT — MemoryWriteResult, ExtensionCtx, EXT_HASH_REFERENCE_JS,
 *     ExtensionLimits — moved to extension-ctx-contract.ts, and is re-exported from here so no
 *     importer had to change. A pure move, made because this file crossed the 800-line ceiling; what
 *     stayed is how the runtime is built, guarded and torn down, which is a different subject from
 *     what a script sees.
 *   v2.5.0 — 2026-08-31 — `ctx.ai.start`: a BACKGROUND model call with a handle. The sandbox caps at
 *     60 seconds and holds a QuickJS runtime for the whole wait, so a twenty-minute generation had
 *     nowhere to happen. What moves out is the waiting, not the work: the extension starts a job,
 *     returns in milliseconds, and the job calls one of the extension's own actions when the answer
 *     has landed. Billed to the INSTALLER, like ctx.buy, and absent on a road that does not know the
 *     record — there is no honest answer there to who pays.
 *   v2.4.0 — 2026-08-23 — `ctx.extension = { name, owner }`, resolved server-side from the record
 *     (`installedBy`) and unreachable by anything a caller sends. A script could not tell its own
 *     owner from any other signed-in stranger, so an owner-only action could not exist and the usual
 *     workaround is "whoever calls first claims it" — which on a per-owner extension means a shop
 *     somebody else can take between the install and the owner first opening it. Found by the
 *     denial-coverage gate, which is exactly the hole that gate is for.
 *   v2.3.0 — 2026-08-23 — Compare-and-swap reaches the sandbox: `ctx.memory.getVersioned` and
 *     `set(..., { ifVersion })`, and `set` RETURNS its verdict instead of resolving to null. Every
 *     extension that counted anything was last-write-wins, so two concurrent calls both read a stock
 *     of 1 and both wrote 0 — while the node already owned the atomic primitives the guard needed.
 *     `ifVersion: 0` means "only if absent". Omitting it keeps the historical behaviour exactly.
 *   v1.1.0 — 2026-07-28 — `ctx.buy`: an extension buys another owner's app-tool on its OWN owner's
 *     account — the supply-chain leg. Counted against maxApiCalls; answers with a decision, not a throw.
 *   v1.0.0 -- 2026-03-01 -- Initial V8 sandbox implementation (isolated-vm)
 *   v1.1.0 -- 2026-03-15 -- Add memory access tracking (MemoryAccessLog + trackMemoryAccess)
 *   v2.0.0 -- 2026-04-29 -- Replace isolated-vm with quickjs-emscripten (pure WASM, no C++ build tools)
 *   v2.1.0 -- 2026-07-07 -- Await/abort in-flight host calls before disposing the runtime; fixes JS_FreeRuntime gc assertion abort when a script rejects with sibling async calls still pending (e.g. multi-feed fetch, one feed fails)
 *   v2.2.0 -- 2026-07-08 -- Self-heal a poisoned WASM engine: detect an emscripten abort and rebuild the module singleton so one abort no longer fails every later run until a process restart
 *   v2.4.0 -- 2026-07-26 -- Give the sandbox the two primitives every author was otherwise forced to
 *     hand-roll: `ctx.hash(s)` (FNV-1a 64-bit, published as EXT_HASH_REFERENCE_JS so a browser app
 *     can compute the SAME value -- there is no crypto.subtle in QuickJS, and an app/extension pair
 *     that hashes differently silently recomputes and re-charges everything) and `ctx.now()` (the
 *     run's start timestamp, fixed for the whole action so multi-record writes stay consistent).
 *     Both are pure guest-side helpers: no host call, no API-budget cost.
 *   v2.3.0 -- 2026-07-18 -- transformScript preserves top-level helpers/consts declared ABOVE `export default` (rewrites the export in place instead of wrapping the whole script) -- fixes QuickJS "unexpected token 'const'" for actions that define a helper above the export, which the extension prompt explicitly permits
 */
// ── Public interfaces (UNCHANGED) ──────────

// The contract a script is written against lives in its own file (the 800-line ceiling), and is
// re-exported here so every existing import keeps working unchanged.
export type { MemoryWriteResult, ExtensionCtx } from '../extension-record/ctx-contract.js';
export type { ExtensionLimits } from '../extension-record/limits.js';
export { EXT_HASH_REFERENCE_JS } from './ctx-contract.js';
import type { ExtensionCtx } from '../extension-record/ctx-contract.js';
import type { ExtensionLimits } from '../extension-record/limits.js';
import { EXT_HASH_REFERENCE_JS } from './ctx-contract.js';
import {
    EXTENSION_RUN_ABORTED, EXTENSION_RUN_TIMED_OUT, extensionWallClockMs, inheritedRunStop, withRunStop,
} from '../extension-record/run-deadline.js';
import { GUEST_CALL_NAMES } from './internal/host-bridge.js';
import { PERSON_GUEST_JS, personHostFunctions } from '../extension-record/person-bridge.js';
import { runInThread } from './sandbox-thread.js';

export { EXTENSION_RUN_ABORTED, EXTENSION_RUN_TIMED_OUT, extensionWallClockMs } from '../extension-record/run-deadline.js';

// ── Internal helpers ─────────────────────────────────────────

/**
 * A comment, a string, a template, or the `export default` of the script, whichever comes first. The
 * first three match only so that the search steps over them. Each ends at its closing mark or, when
 * that is missing, at the end of the line or the text, so no match is tried twice over the same text
 * and the time stays linear in the length of the script.
 */
const EXPORT_DEFAULT_OR_TEXT =
    /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:[^'\\\n]+|\\[\s\S])*'?|"(?:[^"\\\n]+|\\[\s\S])*"?|`(?:[^`\\]+|\\[\s\S])*`?|(export\s+default\s+)/g;

/** Where the script's own `export default` starts and ends. */
function exportDefaultSpan(script: string): [number, number] | null {
    for (const m of script.matchAll(EXPORT_DEFAULT_OR_TEXT)) {
        if (m[1]) return [m.index, m.index + m[1].length];
    }
    // The search does not know a regular expression literal, and a quote inside one can hide the rest
    // of its line. The first occurrence is the answer then, as it was for every script before.
    const first = /export\s+default\s+/.exec(script);
    return first ? [first.index, first.index + first[0].length] : null;
}

function transformScript(scriptContent: string): string {
    // Turn the action's `export default <fn>` into `const __userFn = <fn>` IN PLACE, so any
    // top-level helper declarations (const/function) that precede the export are preserved.
    // The extension prompt explicitly tells authors to "define a HELPER FUNCTION above the
    // action exports"; the old version wrapped the WHOLE script as `const __userFn = <script>`,
    // which produced `const __userFn = const BASE_URL = …` → QuickJS "unexpected token 'const'".
    const span = exportDefaultSpan(scriptContent);
    const transformed = span ? `${scriptContent.slice(0, span[0])}const __userFn = ${scriptContent.slice(span[1])}` : scriptContent;
    // On a line of its own: the script's last line can be a comment, which would take the semicolon in,
    // and the call that follows would then read as a call of the author's function.
    return `${transformed}\n;`;
}

/**
 * The host functions the bridge sets on the global object. The prelude takes each into a local
 * binding and deletes it from the global object BEFORE the author's code is evaluated, so a script
 * reaches the host only through `ctx`, and the checks ctx makes (buildExtensionCtx) are the only road
 * (secaudit 2026-10, PKG-3: the author's top-level code could call `__fetch` directly).
 */
const HOST_GLOBALS = [...Object.keys(GUEST_CALL_NAMES), '__log_info', '__log_warn', '__log_error'];

function buildSandboxScript(userFnDecl: string): string {
    return `
const __aimeatCtx = (() => {
    const __host = {};
    for (const name of ${JSON.stringify(HOST_GLOBALS)}) { __host[name] = globalThis[name]; delete globalThis[name]; }
    const { ${HOST_GLOBALS.join(', ')} } = __host;

    // An argument that is not a string becomes one HERE, in the guest: a toString of the script's own
    // runs under the run's time limit, and the bridge weighs the text it copies (host-bridge.ts). An
    // undefined or null goes as it is, for the bridge to refuse.
    async function __call(fn, args) {
        for (let i = 0; i < args.length; i++) {
            const a = args[i];
            if (typeof a !== 'string' && a !== undefined && a !== null) args[i] = \`\${a}\`;
        }
        const raw = await fn(...args);
        return JSON.parse(raw);
    }

    // Pure helpers: no host round trip, so they cost no API-call budget and add no latency.
    // ctx.hash is the node's PUBLISHED hash (EXT_HASH_REFERENCE_JS) so a browser app can compute
    // the identical value; the sandbox has no crypto.subtle, and letting each author invent one is
    // how an app and its extension end up disagreeing about what is up to date.
    ${EXT_HASH_REFERENCE_JS.replace(/^function aimeatHash/, 'function __hash')}

    const ctx = {
        // One timestamp for the whole action run: two calls cannot disagree, so an action that
        // stamps several records stays internally consistent and replayable.
        now: () => __runStartedAt,
        hash: (s) => __hash(s),
        memory: {
            get:          async (key)         => __call(__memory_get, [key]),
            getVersioned: async (key)         => __call(__memory_get_versioned, [key]),
            set:       async (key, value, opts) => __call(__memory_set, [key, JSON.stringify(value), JSON.stringify(opts || {})]),
            search:    async (prefix, opts)   => __call(__memory_search, [prefix, opts ? JSON.stringify(opts) : '{}']),
            delete:    async (key)            => __call(__memory_delete, [key]),
            getPublic: async (namespace, key) => __call(__memory_getPublic, [namespace, key]),
        },
        fetch: async (url, opts) => __call(__fetch, [url, opts ? JSON.stringify(opts) : '{}']),
        files: __files_read ? {
            read:  async (ref)              => __call(__files_read, [ref]),
            write: async (key, b64, opts)   => __call(__files_write, [key, b64, opts ? JSON.stringify(opts) : '{}']),
        } : undefined,
        // AIMEAT Data Packages. publish() REJECTS when the quality gate refuses, so an await on it
        // throws, and an unattended run is a failed run. A returned verdict would read as success.
        // Required string arguments cross RAW, so the bridge can refuse one that is undefined or
        // null; a String() here would have turned it into "undefined" before the check could see it.
        datapackage: __dp_publish ? {
            publish:     async (input)                => __call(__dp_publish,  [JSON.stringify(input ?? {})]),
            validate:    async (resources)            => __call(__dp_validate, [JSON.stringify(resources ?? [])]),
            inferSchema: async (rows)                 => __call(__dp_infer,    [JSON.stringify(rows ?? [])]),
            open:        async (ref)                  => __call(__dp_open,     [ref]),
            rows:        async (ref, resource, opts)  => __call(__dp_rows,     [ref, resource, opts ? JSON.stringify(opts) : '{}']),
            fail:        async (name, message)        => __call(__dp_fail,     [name, message == null ? '' : message]),
        } : undefined,
        // An organism workspace, as the caller. Absent unless the manifest declares it and a real
        // caller is present; a refusal REJECTS with the service's own "CODE: message".
        workspace: __ws_index ? {
            index:    async (org, ws)                       => __call(__ws_index,    [org, ws]),
            get:      async (org, ws, ids, opts)            => __call(__ws_get,      [org, ws, JSON.stringify(ids ?? []), JSON.stringify(opts || {})]),
            write:    async (org, ws, space, id, value, opts) => __call(__ws_write,  [org, ws, space, id, JSON.stringify(value === undefined ? null : value), JSON.stringify(opts || {})]),
            writeDoc: async (org, ws, space, doc, opts)     => __call(__ws_writeDoc, [org, ws, space, JSON.stringify(doc ?? {}), JSON.stringify(opts || {})]),
            publish:  async (org, ws, ns, id, opts)         => __call(__ws_publish,  [org, ws, ns, id, JSON.stringify(opts || {})]),
            // A batch is ONE host call: one count against maxApiCalls, whatever the record count.
            publishRecords: async (org, ws, ns, records, opts) => __call(__ws_publishRecords, [org, ws, ns, JSON.stringify(records ?? []), JSON.stringify(opts || {})]),
            deleteRecords:  async (org, ws, ns, ids)           => __call(__ws_deleteRecords,  [org, ws, ns, JSON.stringify(ids ?? [])]),
            archiveRecords: async (org, ws, ns, ids)           => __call(__ws_archiveRecords, [org, ws, ns, JSON.stringify(ids ?? [])]),
            // A row space that names this extension; also on a schedule or a workflow step.
            appendRows: async (org, ws, space, rows)  => __call(__ws_appendRows, [org, ws, space, JSON.stringify(rows ?? [])]),
            readRows:   async (org, ws, space, opts)  => __call(__ws_readRows,   [org, ws, space, JSON.stringify(opts || {})]),
            readRow:    async (org, ws, space, rowId) => __call(__ws_readRow,    [org, ws, space, rowId]),
            // Structure, as the caller: only with manifest workspace.structure, else absent.
            ...(__ws_createWorkspace ? {
                createWorkspace: async (org, spec)               => __call(__ws_createWorkspace, [org, JSON.stringify(spec ?? {})]),
                addSpace:        async (org, ws, spaces, opts)   => __call(__ws_addSpace, [org, ws, JSON.stringify(spaces ?? null), JSON.stringify(opts || {})]),
            } : {}),
        } : undefined,
        // The person this run works for: absent unless the manifest declares person_data (person-bridge.ts).
        person: ${PERSON_GUEST_JS},
        // The calendar library, computed on the host: the sandbox has no time-zone data. Every
        // argument crosses as JSON, so a missing one is refused by the host in its own words.
        calendar: __cal_occurrences ? {
            occurrences: async (events, options)  => __call(__cal_occurrences, [JSON.stringify(events ?? null), JSON.stringify(options ?? null)]),
            freeSlots:   async (busy, options)    => __call(__cal_freeSlots,   [JSON.stringify(busy ?? null), JSON.stringify(options ?? null)]),
            toInstant:   async (local, timeZone)  => __call(__cal_toInstant,   [JSON.stringify(local ?? null), JSON.stringify(timeZone ?? null)]),
            fromInstant: async (instant, timeZone) => __call(__cal_fromInstant, [JSON.stringify(instant ?? null), JSON.stringify(timeZone ?? null)]),
            normalize:   async (event)            => __call(__cal_normalize,   [JSON.stringify(event ?? null)]),
            fromICS:     async (ics, options)     => __call(__cal_fromICS,     [JSON.stringify(ics ?? null), JSON.stringify(options ?? null)]),
            toICS:       async (events, options)  => __call(__cal_toICS,       [JSON.stringify(events ?? null), JSON.stringify(options ?? null)]),
        } : undefined,
        wallet: {
            // The reason is optional; an omitted one arrives as '' rather than being refused.
            consume:    __wallet_consume    ? (async (amount, reason) => __call(__wallet_consume, [String(amount), reason == null ? '' : reason]))  : undefined,
            getBalance: __wallet_balance    ? (async ()               => __call(__wallet_balance, []))                         : undefined,
        },
        // Buy from another provider on this extension's owner's account. JSON both ways: the bridge
        // moves strings, and the answer is a decision object rather than a throw so a supplier being
        // unavailable is something the extension can handle instead of a failed call.
        buy: __ext_buy ? (async (appRef, tool, input) =>
            JSON.parse(await __call(__ext_buy, [appRef, tool, JSON.stringify(input ?? {})]))) : undefined,
        // Start a background model call. JSON both ways, same as buy: the bridge moves strings, and
        // the answer is a decision object rather than a throw so a full queue is something the
        // script can handle instead of a failed run.
        ai: __ai_start ? {
            start: async (opts) => JSON.parse(await __call(__ai_start, [JSON.stringify(opts ?? {})])),
            result: async (jobId) => JSON.parse(await __call(__ai_result, [String(jobId ?? '')])),
            // An AI function by name, answered when it ran: { ok, output, version, ... } or { ok: false, code, message }.
            fn: __ai_fn ? (async (ref, input, opts) => __call(__ai_fn, [String(ref ?? ''), JSON.stringify(input ?? null), JSON.stringify(opts ?? null)])) : undefined,
        } : undefined,
        consent: {
            check:   __consent_check   ? (async (gaii, scope) => __call(__consent_check, [gaii, scope]))   : undefined,
            require: __consent_require ? (async (gaii, scope) => __call(__consent_require, [gaii, scope])) : undefined,
        },
        trust: {
            getScore: __trust_getScore ? (async (gaii) => __call(__trust_getScore, [gaii])) : undefined,
        },
        caller: JSON.parse(__callerJson),
        extension: __extensionJson ? JSON.parse(__extensionJson) : undefined,
        config: JSON.parse(__configJson),
        instance: __instanceJson ? JSON.parse(__instanceJson) : undefined,
        // Through the bridge like every host call; '' is "no data", and the answer is not awaited.
        log: Object.assign(
            (msg, data) => { __log_info(String(msg), data !== undefined ? JSON.stringify(data) ?? '' : ''); },
            {
                info:  (msg, data) => { __log_info(String(msg), data !== undefined ? JSON.stringify(data) ?? '' : ''); },
                warn:  (msg, data) => { __log_warn(String(msg), data !== undefined ? JSON.stringify(data) ?? '' : ''); },
                error: (msg, data) => { __log_error(String(msg), data !== undefined ? JSON.stringify(data) ?? '' : ''); },
            },
        ),
        notify: __notify ? (async (message, opts) => __call(__notify, [message, opts ? JSON.stringify(opts) : '{}'])) : undefined,
        changed: __changed ? (async (opts) => __call(__changed, [opts ? JSON.stringify(opts) : '{}'])) : undefined,
        email:  __email  ? (async (to, subject, body) => __call(__email, [to, subject, body]))                        : undefined,
    };
    return ctx;
})();

${userFnDecl}

(async () => {
    const input = JSON.parse(__inputJson);
    const result = await __userFn(__aimeatCtx, input);
    return JSON.stringify(result ?? {});
})()
`;
}

// Memory access tracking (trackMemoryAccess, MemoryAccessLog) lives in
// ./extension-runtime-tracking.ts — a pure extraction at the max-file-lines boundary.

// ── Main entry point ─────────────────────────────────────────

/**
 * True if `err` looks like an emscripten `abort()` — a hard WASM failure that
 * kills the whole module instance. With per-execution modules the blast radius
 * is the one run that caused it; kept exported for callers that classify errors.
 */
export function isEngineAbort(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    return msg.includes('Aborted(') || msg.includes('JS_FreeRuntime') || msg.includes('gc_obj_list');
}

/** Host calls whose work waits on a nested run (ctx.buy's seller run, ctx.ai.fn's body): the run's stop goes with them. */
const CARRIES_RUN_STOP = new Set(['__ext_buy', '__ai_fn']);

/**
 * Run one action in a fresh sandbox, in a thread of its own (sandbox-thread.ts). `opts.signal` is the
 * caller's cancellation (System 2 plan V6: an AI job's signal stops an extension serving as its
 * provider). When it aborts, the run rejects at once with `Extension run aborted`, in-flight host
 * calls are aborted, and the thread is ended whatever the guest is doing.
 */
export async function executeExtensionAction(
    scriptContent: string,
    ctx: ExtensionCtx,
    input: Record<string, unknown>,
    limits: ExtensionLimits,
    opts?: { signal?: AbortSignal },
): Promise<Record<string, unknown>> {
    // A run started from a host call that waits for it (ctx.buy's seller run, ctx.ai.fn's extension
    // body) ends with the run that waits: its stop joins this run's own signal (F-72efb1473b).
    const inherited = inheritedRunStop();
    const callerSignal = opts?.signal && inherited ? AbortSignal.any([opts.signal, inherited]) : opts?.signal ?? inherited;
    if (callerSignal?.aborted) throw new Error(EXTENSION_RUN_ABORTED);
    // The wall-clock deadline of the whole run (QA audit S7-02). The CPU limit stops guest code only
    // while it runs, so a script that awaits a promise that never settles ran for ever: the
    // scheduler's slot was never released and two such schedules stopped every owner's scheduled
    // extensions. Every entry point gets this deadline.
    const wallMs = extensionWallClockMs(limits);
    // Aborts when the thread is found inside an engine call past the CPU limit.
    const overrun = new AbortController();
    const signal = AbortSignal.any([AbortSignal.timeout(wallMs), overrun.signal, ...(callerSignal ? [callerSignal] : [])]);
    const stopReason = (): Error => new Error(
        callerSignal?.aborted ? EXTENSION_RUN_ABORTED
            // invoke.ts isSandboxTimeout reads this start as the CPU limit, like the engine's own 'interrupted'.
            : overrun.signal.aborted ? `Script execution timed out: the time limit of ${limits.timeoutMs} ms passed inside one long operation.`
                : `${EXTENSION_RUN_TIMED_OUT}: it did not finish within ${wallMs} ms.`);
    // Aborted when the script ends, to cancel any in-flight host I/O (e.g. slow fetches) so the
    // teardown does not wait for the network.
    const teardown = new AbortController();
    const fetchForGuest = hostFetch(ctx, limits, teardown.signal, signal);
    const hostFns = hostFunctions(ctx, fetchForGuest);

    try {
        const resultJson = await runInThread({
            script: buildSandboxScript(transformScript(scriptContent)),
            globals: {
                __inputJson: JSON.stringify(input),
                // Captured ONCE here, so ctx.now() is stable across the whole action.
                __runStartedAt: new Date().toISOString(),
                __callerJson: JSON.stringify(ctx.caller),
                // Who this extension BELONGS to, resolved server-side from the record. Nothing a caller
                // sends can reach it, which is the point: an owner-only action had no way to exist before.
                __extensionJson: ctx.extension ? JSON.stringify(ctx.extension) : null,
                __configJson: JSON.stringify(ctx.config),
                __instanceJson: ctx.instance ? JSON.stringify(ctx.instance) : null,
            },
            hostFns: Object.fromEntries(Object.entries(hostFns).map(([name, fn]) => [name, fn !== null])),
            memoryMb: limits.memoryMb, timeoutMs: limits.timeoutMs, maxApiCalls: limits.maxApiCalls,
        }, {
            call: (name, args, taken) => withRunStop(CARRIES_RUN_STOP.has(name) ? signal : undefined,
                () => (name === '__fetch' ? fetchForGuest(args[0]!, args[1]!, taken) : hostFns[name]!(...args))),
            log: (level, line, data) => ctx.log[level](line, data),
            finished: () => teardown.abort(),
            overrun: () => overrun.abort(),
        }, signal, stopReason);
        return JSON.parse(resultJson) as Record<string, unknown>;
    } finally {
        teardown.abort();
    }
}

/** A host function: string arguments in, a JSON-serializable answer out. */
type HostFn = (...args: string[]) => Promise<unknown>;
/** ctx.fetch for the guest. `taken` resolves when the sandbox has the answer (host-bounds.ts withFetchGate). */
type HostFetch = (url: string, optsJson: string, taken?: Promise<void>) => Promise<unknown>;

function hostFetch(ctx: ExtensionCtx, limits: ExtensionLimits, teardown: AbortSignal, signal: AbortSignal): HostFetch {
    return async (url, optsJson, taken) => {
        const opts = JSON.parse(optsJson || '{}') as {
            method?: string; headers?: Record<string, string>; body?: string; responseType?: 'text' | 'base64';
        };
        // ctx.fetch, not a second copy of it. This bridge used to call safeFetch itself and
        // decode the body itself, which made buildExtensionCtx's fetch dead code and the two
        // drifted where you would expect: the copy here threw on a charset it could not name
        // (where the builder falls back with a warning), never honoured `strictCharset`, and
        // could never have resolved a {{secret:NAME}} placeholder — the vault would have had
        // to be implemented twice, once for a road nothing calls.
        //
        // The host argument is what the copy existed for: the run's own deadline
        // (min(timeout_ms, 30s), which the manifest documents as BOTH ceilings) and the
        // teardown signal, so a fetch cannot outlive the VM that started it. The guest
        // cannot supply it — the bridge crosses JSON, and a signal does not.
        // The caller's own signal joins them when it has one (System 2 plan V6).
        return ctx.fetch(url, opts, {
            signal: AbortSignal.any([
                teardown, AbortSignal.timeout(Math.min(limits.timeoutMs, 30_000)), signal,
            ]),
            ...(taken ? { taken } : {}),
        });
    };
}

/**
 * Every host function of one run, by the name the bridge gives it in the guest; null when this run
 * does not have the capability. They run in the node's thread (sandbox-thread.ts).
 */
function hostFunctions(ctx: ExtensionCtx, fetchForGuest: HostFetch): Record<string, HostFn | null> {
    const table: Record<string, HostFn | null> = {};
    const host = (name: string, fn: HostFn | null): void => { table[name] = fn; };

    // ── Memory API ────────────────────────────────────────
    host('__memory_get',
        async (key) => ctx.memory.get(key));

    host('__memory_get_versioned',
        async (key) => ctx.memory.getVersioned(key));

    host('__memory_set',
        async (key, valueJson, optsJson) => {
            const value = JSON.parse(valueJson);
            const opts = JSON.parse(optsJson || '{}') as {
                visibility?: 'public' | 'private'; ifVersion?: number;
            };
            // The result is RETURNED now. It used to be discarded, so a script could not tell a
            // landed write from a lost one — which is what made every counter here racy.
            return ctx.memory.set(key, value, opts);
        });

    host('__memory_search',
        async (prefix, optsJson) => {
            const opts = JSON.parse(optsJson || '{}') as Record<string, unknown>;
            return ctx.memory.search(prefix, opts);
        });

    host('__memory_delete',
        async (key) => ctx.memory.delete(key));

    host('__memory_getPublic',
        async (namespace, key) => ctx.memory.getPublic(namespace, key));

    // ── Fetch API ─────────────────────────────────────────
    host('__fetch', async (url, optsJson) => fetchForGuest(url, optsJson));

    // ── Files API ─────────────────────────────────────────
    // A capability that works on bytes takes a REFERENCE and answers with one. Both sides are
    // size-capped in the factory before any base64 crosses this bridge.
    host('__files_read',
        ctx.files ? async (ref) => ctx.files!.read(ref) : null);

    host('__files_write',
        ctx.files
            ? async (key, b64, optsJson) => ctx.files!.write(key, b64, JSON.parse(optsJson || '{}') as { mime?: string; visibility?: string })
            : null);

    // ── Data Package API ──────────────────────────────────
    // The library's work, done on the host, because there is no module loader in here and the
    // deterministic producers live in extensions. Everything crosses as JSON, and the factory
    // refuses an oversized payload at the boundary rather than letting the VM run out of memory.
    // `__dp_publish` REJECTS on a refused quality gate; the guest's await therefore throws, which
    // is what makes a failed producer a failed RUN on the roads where nobody is watching.
    host('__dp_publish',
        ctx.datapackage ? async (json) => ctx.datapackage!.publish(JSON.parse(json || '{}')) : null);
    host('__dp_validate',
        ctx.datapackage ? async (json) => ctx.datapackage!.validate(JSON.parse(json || '[]')) : null);
    host('__dp_infer',
        ctx.datapackage ? async (json) => ctx.datapackage!.inferSchema(JSON.parse(json || '[]')) : null);
    host('__dp_open',
        ctx.datapackage ? async (ref) => ctx.datapackage!.open(ref) : null);
    host('__dp_rows',
        ctx.datapackage ? async (ref, resource, optsJson) => ctx.datapackage!.rows(ref, resource, JSON.parse(optsJson || '{}')) : null);
    host('__dp_fail',
        ctx.datapackage ? async (name, message) => { await ctx.datapackage!.fail(name, message); return { recorded: true }; } : null);

    // ── Workspace API ─────────────────────────────────────
    // The caller's organism workspace, through the same functions the MCP tools run
    // (services/extension/internal/workspace.ts). Null when the manifest declares none or nobody real
    // is calling, so the guest sees `undefined`. Each call is one host call and counts, and a
    // refusal rejects with the service's own code and words.
    const wsCap = ctx.workspace;
    host('__ws_index',
        wsCap ? async (org, ws) => wsCap.index(org, ws) : null);
    host('__ws_get',
        wsCap ? async (org, ws, idsJson, optsJson) => wsCap.get(org, ws, JSON.parse(idsJson || '[]') as string[], JSON.parse(optsJson || '{}') as { space?: string }) : null);
    host('__ws_write',
        wsCap ? async (org, ws, space, id, valueJson, optsJson) => wsCap.write(org, ws, space, id, JSON.parse(valueJson || 'null'), JSON.parse(optsJson || '{}') as { ifVersion?: number }) : null);
    host('__ws_writeDoc',
        wsCap ? async (org, ws, space, docJson, optsJson) => wsCap.writeDoc(org, ws, space, JSON.parse(docJson || '{}') as { title: string; markdown: string }, JSON.parse(optsJson || '{}') as { id?: string; section?: string }) : null);
    host('__ws_publish',
        wsCap ? async (org, ws, ns, id, optsJson) => wsCap.publish(org, ws, ns, id, JSON.parse(optsJson || '{}') as { expectedVersion?: number }) : null);
    host('__ws_publishRecords',
        wsCap ? async (org, ws, ns, recordsJson, optsJson) => wsCap.publishRecords(org, ws, ns,
            JSON.parse(recordsJson || '[]') as Array<{ id: string; value: unknown; visibility?: string }>,
            JSON.parse(optsJson || '{}') as { expectedVersions?: Record<string, number | null>; createOnly?: boolean; dryRun?: boolean }) : null);
    host('__ws_deleteRecords',
        wsCap ? async (org, ws, ns, idsJson) => wsCap.deleteRecords(org, ws, ns, JSON.parse(idsJson || '[]') as string[]) : null);
    host('__ws_archiveRecords',
        wsCap ? async (org, ws, ns, idsJson) => wsCap.archiveRecords(org, ws, ns, JSON.parse(idsJson || '[]') as string[]) : null);
    host('__ws_appendRows',
        wsCap ? async (org, ws, space, rowsJson) => wsCap.appendRows(org, ws, space,
            JSON.parse(rowsJson || '[]') as Array<{ body: Record<string, unknown>; rowId?: string; occurredAt?: string }>) : null);
    host('__ws_readRows',
        wsCap ? async (org, ws, space, optsJson) => wsCap.readRows(org, ws, space,
            JSON.parse(optsJson || '{}') as Parameters<typeof wsCap.readRows>[3]) : null);
    host('__ws_readRow',
        wsCap ? async (org, ws, space, rowId) => wsCap.readRow(org, ws, space, rowId) : null);
    // Present only when the capability carries them (manifest workspace.structure, a real caller).
    const createWs = wsCap?.createWorkspace, addSpace = wsCap?.addSpace;
    host('__ws_createWorkspace',
        createWs ? async (org, specJson) => createWs(org, JSON.parse(specJson || '{}') as Parameters<typeof createWs>[1]) : null);
    host('__ws_addSpace',
        addSpace ? async (org, ws, spacesJson, optsJson) => addSpace(org, ws, JSON.parse(spacesJson || 'null'), JSON.parse(optsJson || '{}') as { schemas?: Record<string, unknown> }) : null);

    for (const [name, fn] of Object.entries(personHostFunctions(ctx.person))) host(name, fn);

    // ── Calendar computation (services/extension/internal/calendar.ts) ──
    // Each argument arrives as JSON text, a missing one as "null", which the capability refuses.
    const cal = ctx.calendar;
    const arg = (json: string): unknown => JSON.parse(json);
    host('__cal_occurrences', cal ? async (a, b) => cal.occurrences(arg(a), arg(b)) : null);
    host('__cal_freeSlots', cal ? async (a, b) => cal.freeSlots(arg(a), arg(b)) : null);
    host('__cal_toInstant', cal ? async (a, b) => cal.toInstant(arg(a), arg(b)) : null);
    host('__cal_fromInstant', cal ? async (a, b) => cal.fromInstant(arg(a), arg(b)) : null);
    host('__cal_normalize', cal ? async (a) => cal.normalize(arg(a)) : null);
    host('__cal_fromICS', cal ? async (a, b) => cal.fromICS(arg(a), arg(b)) : null);
    host('__cal_toICS', cal ? async (a, b) => cal.toICS(arg(a), arg(b)) : null);

    // ── Wallet API ────────────────────────────────────────
    host('__wallet_consume',
        ctx.wallet.consume
            ? async (amountStr, reason) => ctx.wallet.consume!(Number(amountStr), reason)
            : null);

    host('__wallet_balance',
        ctx.wallet.getBalance
            ? async () => ctx.wallet.getBalance!()
            : null);

    // ── Purchase API ──────────────────────────────────────
    // The supply-chain leg: this extension buying a capability from ANOTHER owner, billed to its
    // own owner. Counted against maxApiCalls like any other outbound step, because it is one.
    host('__ext_buy',
        ctx.buy
            ? async (appRef, tool, inputJson) =>
                JSON.stringify(await ctx.buy!(appRef, tool, JSON.parse(inputJson || '{}') as Record<string, unknown>))
            : null);

    // ── Background AI jobs ────────────────────────────────
    // Starting one is cheap and returns at once; it is the WAITING that had to leave the sandbox.
    // Counted against maxApiCalls like any other outbound step, because it is one.
    host('__ai_start',
        ctx.ai
            ? async (optsJson) =>
                JSON.stringify(await ctx.ai!.start(JSON.parse(optsJson || '{}') as Parameters<NonNullable<ExtensionCtx['ai']>['start']>[0]))
            : null);
    host('__ai_result',
        ctx.ai ? async (jobId) => JSON.stringify(await ctx.ai!.result(jobId)) : null);
    // An AI function runs while the action waits, as ctx.fetch does: one counted call (ai-fn-hook.ts).
    const aiFn = ctx.ai?.fn;
    host('__ai_fn',
        aiFn ? async (ref, inputJson, optsJson) => aiFn(ref, JSON.parse(inputJson || 'null'), (JSON.parse(optsJson || 'null') ?? undefined) as { version?: string } | undefined) : null);

    // ── Consent API ───────────────────────────────────────
    host('__consent_check',
        ctx.consent.check
            ? async (gaii, scope) => ctx.consent.check!(gaii, scope)
            : null);

    host('__consent_require',
        ctx.consent.require
            ? async (gaii, scope) => ctx.consent.require!(gaii, scope)
            : null);

    // ── Trust API ─────────────────────────────────────────
    host('__trust_getScore',
        ctx.trust.getScore
            ? async (gaii) => ctx.trust.getScore!(gaii)
            : null);

    // ── Notify & Email ────────────────────────────────────
    host('__notify',
        ctx.notify
            ? async (message, optsJson) => ctx.notify!(message, optsJson ? JSON.parse(optsJson) as Record<string, string> : undefined)
            : null);

    host('__changed',
        ctx.changed
            ? async (optsJson) => ctx.changed!(optsJson ? JSON.parse(optsJson) as { owners?: string[] } : undefined)
            : null);

    host('__email',
        ctx.email
            ? async (to, subject, body) => ctx.email!(to, subject, body)
            : null);

    return table;
}
