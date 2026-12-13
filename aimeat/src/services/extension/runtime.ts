/**
 * @file src/services/extension/runtime.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description QuickJS WASM Sandbox Runtime for AIMEAT Extension Actions.
 *   Executes user-provided extension scripts in a sandboxed QuickJS engine
 *   compiled to WASM via `quickjs-emscripten`. The sandbox has NO access to
 *   Node.js globals (process, require, Buffer, etc.) -- only a controlled
 *   `ctx` API proxy.
 * @version-history
 *   2026-12-14 — `ctx.workspace.createWorkspace` and `addSpace` on two host functions, bridged only
 *     when the capability carries them (services/extension/workspace.ts).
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
import { newQuickJSWASMModule, shouldInterruptAfterDeadline } from 'quickjs-emscripten';
import type { QuickJSContext, QuickJSHandle, QuickJSWASMModule } from 'quickjs-emscripten';

// ── Public interfaces (UNCHANGED) ──────────

// The contract a script is written against lives in its own file (the 800-line ceiling), and is
// re-exported here so every existing import keeps working unchanged.
export type { MemoryWriteResult, ExtensionCtx, ExtensionLimits } from './ctx-contract.js';
export { EXT_HASH_REFERENCE_JS } from './ctx-contract.js';
import type { ExtensionCtx, ExtensionLimits } from './ctx-contract.js';
import { EXT_HASH_REFERENCE_JS } from './ctx-contract.js';
import { EXTENSION_RUN_TIMED_OUT, extensionWallClockMs, untilAborted } from './run-deadline.js';

export { EXTENSION_RUN_TIMED_OUT, extensionWallClockMs } from './run-deadline.js';

// ── Internal helpers ─────────────────────────────────────────

function setStringGlobal(vm: QuickJSContext, name: string, value: string | null): void {
    if (value === null) {
        vm.setProp(vm.global, name, vm.null);
        return;
    }
    const handle = vm.newString(value);
    vm.setProp(vm.global, name, handle);
    handle.dispose();
}

/** Flush the guest microtask queue only while the runtime is still alive. */
function drainJobs(vm: QuickJSContext): void {
    if (vm.runtime.alive) vm.runtime.executePendingJobs();
}

/** The name a script author wrote, for each host function, so a refusal names `ctx.files.write`
 *  rather than the bridge's own `__files_write`. */
const GUEST_CALL_NAMES: Record<string, string> = {
    __memory_get: 'ctx.memory.get', __memory_get_versioned: 'ctx.memory.getVersioned',
    __memory_set: 'ctx.memory.set', __memory_search: 'ctx.memory.search',
    __memory_delete: 'ctx.memory.delete', __memory_getPublic: 'ctx.memory.getPublic',
    __fetch: 'ctx.fetch', __files_read: 'ctx.files.read', __files_write: 'ctx.files.write',
    __dp_publish: 'ctx.datapackage.publish', __dp_validate: 'ctx.datapackage.validate',
    __dp_infer: 'ctx.datapackage.inferSchema', __dp_open: 'ctx.datapackage.open',
    __dp_rows: 'ctx.datapackage.rows', __dp_fail: 'ctx.datapackage.fail',
    __ws_index: 'ctx.workspace.index', __ws_get: 'ctx.workspace.get', __ws_write: 'ctx.workspace.write',
    __ws_writeDoc: 'ctx.workspace.writeDoc', __ws_publish: 'ctx.workspace.publish',
    __ws_publishRecords: 'ctx.workspace.publishRecords', __ws_deleteRecords: 'ctx.workspace.deleteRecords',
    __ws_archiveRecords: 'ctx.workspace.archiveRecords',
    __ws_appendRows: 'ctx.workspace.appendRows', __ws_readRows: 'ctx.workspace.readRows',
    __ws_readRow: 'ctx.workspace.readRow',
    __ws_createWorkspace: 'ctx.workspace.createWorkspace', __ws_addSpace: 'ctx.workspace.addSpace',
    __cal_occurrences: 'ctx.calendar.occurrences', __cal_freeSlots: 'ctx.calendar.freeSlots',
    __cal_toInstant: 'ctx.calendar.toInstant', __cal_fromInstant: 'ctx.calendar.fromInstant',
    __cal_normalize: 'ctx.calendar.normalize', __cal_fromICS: 'ctx.calendar.fromICS', __cal_toICS: 'ctx.calendar.toICS',
    __wallet_consume: 'ctx.wallet.consume', __wallet_balance: 'ctx.wallet.getBalance',
    __ext_buy: 'ctx.buy', __ai_start: 'ctx.ai.start', __ai_result: 'ctx.ai.result', __ai_fn: 'ctx.ai.fn',
    __consent_check: 'ctx.consent.check', __consent_require: 'ctx.consent.require',
    __trust_getScore: 'ctx.trust.getScore', __notify: 'ctx.notify', __changed: 'ctx.changed', __email: 'ctx.email',
};

function registerAsyncHostFn(
    vm: QuickJSContext,
    name: string,
    fn: ((...args: string[]) => Promise<unknown>) | null,
    counter: { count: number },
    maxApiCalls: number,
    inflight: Set<Promise<unknown>>,
): void {
    if (fn === null) {
        vm.setProp(vm.global, name, vm.null);
        return;
    }

    const fnHandle = vm.newFunction(name, (...argHandles: QuickJSHandle[]) => {
        // An undefined or null argument is REFUSED, never converted. getString() below turns any
        // value into its string form, so `ctx.files.write(input.key, input.b64)` with no key used to
        // reach the host as the key "undefined" (and "undefined" decodes as six bytes of base64), a
        // real file was written under that name, and the action returned normally, which a scheduled
        // run or a workflow step records as a success. Every optional argument is JSON-encoded by its
        // guest wrapper before it gets here, so a raw undefined or null at this point is always a
        // value the script meant to pass and did not have. Refused before the budget is counted: no
        // host work happens for it.
        const bad = argHandles.findIndex(h => vm.typeof(h) === 'undefined' || vm.sameValue(h, vm.null));
        if (bad !== -1) {
            const refusal = vm.newPromise();
            const what = vm.typeof(argHandles[bad]) === 'undefined' ? 'undefined' : 'null';
            refusal.reject(vm.newString(`${GUEST_CALL_NAMES[name] ?? name}: argument ${bad + 1} is ${what}. `
                + 'Check the value before the call and throw with your own message when it is missing.'));
            refusal.settled.then(() => drainJobs(vm));
            return refusal.handle;
        }

        const args = argHandles.map(h => vm.getString(h));
        const promise = vm.newPromise();

        counter.count++;
        if (counter.count > maxApiCalls) {
            promise.reject(vm.newString('API call limit exceeded'));
            promise.settled.then(() => drainJobs(vm));
            return promise.handle;
        }

        const hostCall: Promise<void> = fn(...args)
            .then(result => {
                if (vm.alive) {
                    const jsonStr = JSON.stringify(result ?? null);
                    promise.resolve(vm.newString(jsonStr));
                }
            })
            .catch((err: unknown) => {
                if (vm.alive) {
                    const msg = err instanceof Error ? err.message : String(err);
                    promise.reject(vm.newString(msg));
                }
            })
            .finally(() => {
                inflight.delete(hostCall);
                if (vm.alive) promise.settled.then(() => drainJobs(vm));
            });

        // Track the in-flight call so teardown can wait for it to settle its
        // guest promise (and dispose those handles) BEFORE the runtime is freed.
        inflight.add(hostCall);
        return promise.handle;
    });
    vm.setProp(vm.global, name, fnHandle);
    fnHandle.dispose();
}

function registerLogFn(
    vm: QuickJSContext,
    name: string,
    fn: (msg: string, data?: Record<string, unknown>) => void,
): void {
    const fnHandle = vm.newFunction(name, (...argHandles: QuickJSHandle[]) => {
        const msg = vm.getString(argHandles[0]);
        let data: Record<string, unknown> | undefined;
        if (argHandles.length > 1) {
            const raw = vm.dump(argHandles[1]);
            if (raw !== undefined && raw !== null) {
                const dataJson = typeof raw === 'string' ? raw : JSON.stringify(raw);
                data = JSON.parse(dataJson) as Record<string, unknown>;
            }
        }
        fn(msg, data);
    });
    vm.setProp(vm.global, name, fnHandle);
    fnHandle.dispose();
}

function transformScript(scriptContent: string): string {
    // Turn the action's `export default <fn>` into `const __userFn = <fn>` IN PLACE, so any
    // top-level helper declarations (const/function) that precede the export are preserved.
    // The extension prompt explicitly tells authors to "define a HELPER FUNCTION above the
    // action exports"; the old version wrapped the WHOLE script as `const __userFn = <script>`,
    // which produced `const __userFn = const BASE_URL = …` → QuickJS "unexpected token 'const'".
    // For a script that starts directly with `export default` the output is byte-identical to before.
    const transformed = scriptContent.replace(/export\s+default\s+/, 'const __userFn = ').trim();
    return transformed.endsWith(';') ? transformed : `${transformed};`;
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

    async function __call(fn, args) {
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
        log: Object.assign(
            (msg, data) => __log_info(msg, data !== undefined ? JSON.stringify(data) : undefined),
            {
                info:  (msg, data) => __log_info(msg, data !== undefined ? JSON.stringify(data) : undefined),
                warn:  (msg, data) => __log_warn(msg, data !== undefined ? JSON.stringify(data) : undefined),
                error: (msg, data) => __log_error(msg, data !== undefined ? JSON.stringify(data) : undefined),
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
 * One WASM module PER EXECUTION, not a shared singleton (memory trace 2026-08-17).
 *
 * Every runtime created from a shared module allocates inside that module's ONE emscripten
 * linear memory, which grows to the high-water mark of everything that ever ran in it and can
 * never shrink — WASM memory has no way down, and it is invisible to both the V8 heap and the
 * nodejs external counter. On production that was the unexplained ~1.4 GiB anonymous block:
 * a boot wave of extension jobs (190 MB sandbox ceiling each, plus dlmalloc fragmentation
 * inside the WASM heap) ratcheted the shared memory to gigabytes that stayed for the process
 * lifetime, and gating job concurrency did not help because sequential runs share the memory
 * too. A per-execution module costs milliseconds to instantiate and its linear memory is
 * garbage-collected WITH the job, so the process returns to its baseline between runs.
 *
 * This also retires the poisoned-singleton problem: an emscripten abort() used to poison the
 * shared engine for every later run until a reset replaced it (leaking the old module's grown
 * memory, audit finding #6). With per-execution modules an abort dies with its own module.
 */
function newQuickJSModuleForExecution(): Promise<QuickJSWASMModule> {
    return newQuickJSWASMModule();
}

/**
 * True if `err` looks like an emscripten `abort()` — a hard WASM failure that
 * kills the whole module instance. With per-execution modules the blast radius
 * is the one run that caused it; kept exported for callers that classify errors.
 */
export function isEngineAbort(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    return msg.includes('Aborted(') || msg.includes('JS_FreeRuntime') || msg.includes('gc_obj_list');
}

/** The message a run rejects with when its caller's signal aborts. */
export const EXTENSION_RUN_ABORTED = 'Extension run aborted';

/**
 * Run one action in a fresh sandbox. `opts.signal` is the caller's cancellation (System 2 plan V6:
 * an AI job's signal stops an extension serving as its provider). When it aborts, the run rejects at
 * once with `Extension run aborted`; in-flight host calls are aborted, the guest is interrupted at
 * its next instruction, and the sandbox is torn down behind the rejection, after its host calls
 * settle, exactly as on the ordinary path. A run without a signal behaves as it always has.
 */
export async function executeExtensionAction(
    scriptContent: string,
    ctx: ExtensionCtx,
    input: Record<string, unknown>,
    limits: ExtensionLimits,
    opts?: { signal?: AbortSignal },
): Promise<Record<string, unknown>> {
    const callerSignal = opts?.signal;
    if (callerSignal?.aborted) throw new Error(EXTENSION_RUN_ABORTED);
    // The wall-clock deadline of the whole run (QA audit S7-02). The CPU limit is an interrupt
    // handler, which the engine calls only while guest code runs, so a script that awaits a promise
    // that never settles ran for ever: the scheduler's slot was never released and two such
    // schedules stopped every owner's scheduled extensions. Every entry point gets this deadline.
    const wallMs = extensionWallClockMs(limits);
    const deadline = AbortSignal.timeout(wallMs);
    const signal = callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline;
    // Aborted on teardown to cancel any in-flight host I/O (e.g. slow fetches)
    // so cleanup doesn't block on the network. Also aborted when the caller's signal aborts.
    const teardown = new AbortController();
    const run = runInSandbox(scriptContent, ctx, input, limits, teardown, signal);

    // The rejection is not held back until the teardown finishes: a host call that ignores the
    // abort (a slow database read) would otherwise decide how long the caller waits. Promise.race
    // attaches a handler to `run`, so its own later rejection ('interrupted') is not unhandled.
    const stopReason = (): Error => new Error(callerSignal?.aborted
        ? EXTENSION_RUN_ABORTED
        : `${EXTENSION_RUN_TIMED_OUT}: it did not finish within ${wallMs} ms.`);
    let onAbort: () => void = () => {};
    const aborted = new Promise<never>((_, reject) => {
        onAbort = () => { teardown.abort(); reject(stopReason()); };
        signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
        return await Promise.race([run, aborted]);
    } finally {
        signal.removeEventListener('abort', onAbort);
    }
}

async function runInSandbox(
    scriptContent: string,
    ctx: ExtensionCtx,
    input: Record<string, unknown>,
    limits: ExtensionLimits,
    teardown: AbortController,
    signal: AbortSignal | undefined,
): Promise<Record<string, unknown>> {
    const QuickJS = await newQuickJSModuleForExecution();

    const runtime = QuickJS.newRuntime();
    runtime.setMemoryLimit(limits.memoryMb * 1024 * 1024);
    runtime.setMaxStackSize(1024 * 1024);
    const deadline = shouldInterruptAfterDeadline(Date.now() + limits.timeoutMs);
    // With a caller's signal, an abort also interrupts the guest, so a script that catches the
    // aborted host call cannot go on running in a sandbox nobody waits for.
    runtime.setInterruptHandler(signal ? (rt) => signal.aborted || deadline(rt) : deadline);

    const vm = runtime.newContext();

    // In-flight host calls whose guest promises have not settled yet. Disposing
    // the runtime while any are live trips the QuickJS JS_FreeRuntime gc
    // assertion (a hard WASM abort that poisons the shared engine singleton).
    const inflight = new Set<Promise<unknown>>();

    try {
        const counter = { count: 0 };

        // ── Serialized data ──────────────────────────────────
        setStringGlobal(vm, '__inputJson', JSON.stringify(input));
        // Captured ONCE here, so ctx.now() is stable across the whole action.
        setStringGlobal(vm, '__runStartedAt', new Date().toISOString());
        setStringGlobal(vm, '__callerJson', JSON.stringify(ctx.caller));
        // Who this extension BELONGS to, resolved server-side from the record. Nothing a caller
        // sends can reach it, which is the point: an owner-only action had no way to exist before.
        setStringGlobal(vm, '__extensionJson', ctx.extension ? JSON.stringify(ctx.extension) : null);
        setStringGlobal(vm, '__configJson', JSON.stringify(ctx.config));
        setStringGlobal(vm, '__instanceJson', ctx.instance ? JSON.stringify(ctx.instance) : null);

        // ── Memory API ────────────────────────────────────────
        registerAsyncHostFn(vm, '__memory_get',
            async (key) => ctx.memory.get(key),
            counter, limits.maxApiCalls, inflight);

        registerAsyncHostFn(vm, '__memory_get_versioned',
            async (key) => ctx.memory.getVersioned(key),
            counter, limits.maxApiCalls, inflight);

        registerAsyncHostFn(vm, '__memory_set',
            async (key, valueJson, optsJson) => {
                const value = JSON.parse(valueJson);
                const opts = JSON.parse(optsJson || '{}') as {
                    visibility?: 'public' | 'private'; ifVersion?: number;
                };
                // The result is RETURNED now. It used to be discarded, so a script could not tell a
                // landed write from a lost one — which is what made every counter here racy.
                return ctx.memory.set(key, value, opts);
            },
            counter, limits.maxApiCalls, inflight);

        registerAsyncHostFn(vm, '__memory_search',
            async (prefix, optsJson) => {
                const opts = JSON.parse(optsJson || '{}') as Record<string, unknown>;
                return ctx.memory.search(prefix, opts);
            },
            counter, limits.maxApiCalls, inflight);

        registerAsyncHostFn(vm, '__memory_delete',
            async (key) => ctx.memory.delete(key),
            counter, limits.maxApiCalls, inflight);

        registerAsyncHostFn(vm, '__memory_getPublic',
            async (namespace, key) => ctx.memory.getPublic(namespace, key),
            counter, limits.maxApiCalls, inflight);

        // ── Fetch API ─────────────────────────────────────────
        registerAsyncHostFn(vm, '__fetch',
            async (url, optsJson) => {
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
                        teardown.signal, AbortSignal.timeout(Math.min(limits.timeoutMs, 30_000)),
                        ...(signal ? [signal] : []),
                    ]),
                });
            },
            counter, limits.maxApiCalls, inflight);

        // ── Files API ─────────────────────────────────────────
        // A capability that works on bytes takes a REFERENCE and answers with one. Both sides are
        // size-capped in the factory before any base64 crosses this bridge.
        registerAsyncHostFn(vm, '__files_read',
            ctx.files ? async (ref) => ctx.files!.read(ref) : null,
            counter, limits.maxApiCalls, inflight);

        registerAsyncHostFn(vm, '__files_write',
            ctx.files
                ? async (key, b64, optsJson) => ctx.files!.write(key, b64, JSON.parse(optsJson || '{}') as { mime?: string; visibility?: string })
                : null,
            counter, limits.maxApiCalls, inflight);

        // ── Data Package API ──────────────────────────────────
        // The library's work, done on the host, because there is no module loader in here and the
        // deterministic producers live in extensions. Everything crosses as JSON, and the factory
        // refuses an oversized payload at the boundary rather than letting the VM run out of memory.
        // `__dp_publish` REJECTS on a refused quality gate; the guest's await therefore throws, which
        // is what makes a failed producer a failed RUN on the roads where nobody is watching.
        registerAsyncHostFn(vm, '__dp_publish',
            ctx.datapackage ? async (json) => ctx.datapackage!.publish(JSON.parse(json || '{}')) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__dp_validate',
            ctx.datapackage ? async (json) => ctx.datapackage!.validate(JSON.parse(json || '[]')) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__dp_infer',
            ctx.datapackage ? async (json) => ctx.datapackage!.inferSchema(JSON.parse(json || '[]')) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__dp_open',
            ctx.datapackage ? async (ref) => ctx.datapackage!.open(ref) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__dp_rows',
            ctx.datapackage ? async (ref, resource, optsJson) => ctx.datapackage!.rows(ref, resource, JSON.parse(optsJson || '{}')) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__dp_fail',
            ctx.datapackage ? async (name, message) => { await ctx.datapackage!.fail(name, message); return { recorded: true }; } : null,
            counter, limits.maxApiCalls, inflight);

        // ── Workspace API ─────────────────────────────────────
        // The caller's organism workspace, through the same functions the MCP tools run
        // (services/extension/workspace.ts). Null when the manifest declares none or nobody real
        // is calling, so the guest sees `undefined`. Each call is one host call and counts, and a
        // refusal rejects with the service's own code and words.
        const wsCap = ctx.workspace;
        registerAsyncHostFn(vm, '__ws_index',
            wsCap ? async (org, ws) => wsCap.index(org, ws) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__ws_get',
            wsCap ? async (org, ws, idsJson, optsJson) => wsCap.get(org, ws, JSON.parse(idsJson || '[]') as string[], JSON.parse(optsJson || '{}') as { space?: string }) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__ws_write',
            wsCap ? async (org, ws, space, id, valueJson, optsJson) => wsCap.write(org, ws, space, id, JSON.parse(valueJson || 'null'), JSON.parse(optsJson || '{}') as { ifVersion?: number }) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__ws_writeDoc',
            wsCap ? async (org, ws, space, docJson, optsJson) => wsCap.writeDoc(org, ws, space, JSON.parse(docJson || '{}') as { title: string; markdown: string }, JSON.parse(optsJson || '{}') as { id?: string; section?: string }) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__ws_publish',
            wsCap ? async (org, ws, ns, id, optsJson) => wsCap.publish(org, ws, ns, id, JSON.parse(optsJson || '{}') as { expectedVersion?: number }) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__ws_publishRecords',
            wsCap ? async (org, ws, ns, recordsJson, optsJson) => wsCap.publishRecords(org, ws, ns,
                JSON.parse(recordsJson || '[]') as Array<{ id: string; value: unknown; visibility?: string }>,
                JSON.parse(optsJson || '{}') as { expectedVersions?: Record<string, number | null>; createOnly?: boolean; dryRun?: boolean }) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__ws_deleteRecords',
            wsCap ? async (org, ws, ns, idsJson) => wsCap.deleteRecords(org, ws, ns, JSON.parse(idsJson || '[]') as string[]) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__ws_archiveRecords',
            wsCap ? async (org, ws, ns, idsJson) => wsCap.archiveRecords(org, ws, ns, JSON.parse(idsJson || '[]') as string[]) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__ws_appendRows',
            wsCap ? async (org, ws, space, rowsJson) => wsCap.appendRows(org, ws, space,
                JSON.parse(rowsJson || '[]') as Array<{ body: Record<string, unknown>; rowId?: string; occurredAt?: string }>) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__ws_readRows',
            wsCap ? async (org, ws, space, optsJson) => wsCap.readRows(org, ws, space,
                JSON.parse(optsJson || '{}') as Parameters<typeof wsCap.readRows>[3]) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__ws_readRow',
            wsCap ? async (org, ws, space, rowId) => wsCap.readRow(org, ws, space, rowId) : null,
            counter, limits.maxApiCalls, inflight);
        // Present only when the capability carries them (manifest workspace.structure, a real caller).
        const createWs = wsCap?.createWorkspace, addSpace = wsCap?.addSpace;
        registerAsyncHostFn(vm, '__ws_createWorkspace',
            createWs ? async (org, specJson) => createWs(org, JSON.parse(specJson || '{}') as Parameters<typeof createWs>[1]) : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__ws_addSpace',
            addSpace ? async (org, ws, spacesJson, optsJson) => addSpace(org, ws, JSON.parse(spacesJson || 'null'), JSON.parse(optsJson || '{}') as { schemas?: Record<string, unknown> }) : null,
            counter, limits.maxApiCalls, inflight);

        // ── Calendar computation (services/extension/calendar.ts) ──
        // Each argument arrives as JSON text, a missing one as "null", which the capability refuses.
        const cal = ctx.calendar;
        const arg = (json: string): unknown => JSON.parse(json);
        registerAsyncHostFn(vm, '__cal_occurrences', cal ? async (a, b) => cal.occurrences(arg(a), arg(b)) : null, counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__cal_freeSlots', cal ? async (a, b) => cal.freeSlots(arg(a), arg(b)) : null, counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__cal_toInstant', cal ? async (a, b) => cal.toInstant(arg(a), arg(b)) : null, counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__cal_fromInstant', cal ? async (a, b) => cal.fromInstant(arg(a), arg(b)) : null, counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__cal_normalize', cal ? async (a) => cal.normalize(arg(a)) : null, counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__cal_fromICS', cal ? async (a, b) => cal.fromICS(arg(a), arg(b)) : null, counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__cal_toICS', cal ? async (a, b) => cal.toICS(arg(a), arg(b)) : null, counter, limits.maxApiCalls, inflight);

        // ── Wallet API ────────────────────────────────────────
        registerAsyncHostFn(vm, '__wallet_consume',
            ctx.wallet.consume
                ? async (amountStr, reason) => ctx.wallet.consume!(Number(amountStr), reason)
                : null,
            counter, limits.maxApiCalls, inflight);

        registerAsyncHostFn(vm, '__wallet_balance',
            ctx.wallet.getBalance
                ? async () => ctx.wallet.getBalance!()
                : null,
            counter, limits.maxApiCalls, inflight);

        // ── Purchase API ──────────────────────────────────────
        // The supply-chain leg: this extension buying a capability from ANOTHER owner, billed to its
        // own owner. Counted against maxApiCalls like any other outbound step, because it is one.
        registerAsyncHostFn(vm, '__ext_buy',
            ctx.buy
                ? async (appRef, tool, inputJson) =>
                    JSON.stringify(await ctx.buy!(appRef, tool, JSON.parse(inputJson || '{}') as Record<string, unknown>))
                : null,
            counter, limits.maxApiCalls, inflight);

        // ── Background AI jobs ────────────────────────────────
        // Starting one is cheap and returns at once; it is the WAITING that had to leave the sandbox.
        // Counted against maxApiCalls like any other outbound step, because it is one.
        registerAsyncHostFn(vm, '__ai_start',
            ctx.ai
                ? async (optsJson) =>
                    JSON.stringify(await ctx.ai!.start(JSON.parse(optsJson || '{}') as Parameters<NonNullable<ExtensionCtx['ai']>['start']>[0]))
                : null,
            counter, limits.maxApiCalls, inflight);
        registerAsyncHostFn(vm, '__ai_result',
            ctx.ai ? async (jobId) => JSON.stringify(await ctx.ai!.result(jobId)) : null,
            counter, limits.maxApiCalls, inflight);
        // An AI function runs while the action waits, as ctx.fetch does: one counted call (ai-fn-hook.ts).
        const aiFn = ctx.ai?.fn;
        registerAsyncHostFn(vm, '__ai_fn',
            aiFn ? async (ref, inputJson, optsJson) => aiFn(ref, JSON.parse(inputJson || 'null'), (JSON.parse(optsJson || 'null') ?? undefined) as { version?: string } | undefined) : null,
            counter, limits.maxApiCalls, inflight);

        // ── Consent API ───────────────────────────────────────
        registerAsyncHostFn(vm, '__consent_check',
            ctx.consent.check
                ? async (gaii, scope) => ctx.consent.check!(gaii, scope)
                : null,
            counter, limits.maxApiCalls, inflight);

        registerAsyncHostFn(vm, '__consent_require',
            ctx.consent.require
                ? async (gaii, scope) => ctx.consent.require!(gaii, scope)
                : null,
            counter, limits.maxApiCalls, inflight);

        // ── Trust API ─────────────────────────────────────────
        registerAsyncHostFn(vm, '__trust_getScore',
            ctx.trust.getScore
                ? async (gaii) => ctx.trust.getScore!(gaii)
                : null,
            counter, limits.maxApiCalls, inflight);

        // ── Log functions (no API count) ──────────────────────
        registerLogFn(vm, '__log_info', ctx.log.info);
        registerLogFn(vm, '__log_warn', ctx.log.warn);
        registerLogFn(vm, '__log_error', ctx.log.error);

        // ── Notify & Email ────────────────────────────────────
        registerAsyncHostFn(vm, '__notify',
            ctx.notify
                ? async (message, optsJson) => ctx.notify!(message, optsJson ? JSON.parse(optsJson) as Record<string, string> : undefined)
                : null,
            counter, limits.maxApiCalls, inflight);

        registerAsyncHostFn(vm, '__changed',
            ctx.changed
                ? async (optsJson) => ctx.changed!(optsJson ? JSON.parse(optsJson) as { owners?: string[] } : undefined)
                : null,
            counter, limits.maxApiCalls, inflight);

        registerAsyncHostFn(vm, '__email',
            ctx.email
                ? async (to, subject, body) => ctx.email!(to, subject, body)
                : null,
            counter, limits.maxApiCalls, inflight);

        // ── Build and evaluate ────────────────────────────────
        const userFnDecl = transformScript(scriptContent);
        const fullScript = buildSandboxScript(userFnDecl);

        const evalResult = vm.evalCode(fullScript);
        const promiseHandle = vm.unwrapResult(evalResult);

        // resolvePromise registers a .then() inside the guest VM.
        // executePendingJobs flushes the microtask queue so the callback fires.
        // Order matters: register first, flush second, then await.
        const resolveP = vm.resolvePromise(promiseHandle);
        runtime.executePendingJobs();

        // Raced against the run's signal (the caller's abort or the wall-clock deadline), so a guest
        // promise that never settles does not hold this function, and with it the finally below that
        // tears the sandbox down (QA audit S7-02).
        let resolvedResult: Awaited<typeof resolveP>;
        try {
            resolvedResult = signal ? await untilAborted(resolveP, signal, () => new Error(EXTENSION_RUN_ABORTED)) : await resolveP;
        } catch (stopped) {
            if (promiseHandle.alive) promiseHandle.dispose();
            throw stopped;
        }
        promiseHandle.dispose();

        const resultHandle = vm.unwrapResult(resolvedResult);
        const resultJson = vm.getString(resultHandle);
        resultHandle.dispose();

        return JSON.parse(resultJson) as Record<string, unknown>;
    } finally {
        // Cancel in-flight host I/O, then let every outstanding host call settle
        // its guest promise WHILE the VM is still alive so its handles are
        // disposed. Freeing the runtime with live promise objects aborts the
        // WASM engine (JS_FreeRuntime gc assertion). A settling call can enqueue
        // a guest microtask that starts another host call, so loop until drained
        // -- bounded by maxApiCalls, and by teardown making new fetches fail fast.
        teardown.abort();
        try {
            while (inflight.size > 0) {
                await Promise.allSettled([...inflight]);
                // Let the .settled -> executePendingJobs microtasks run before we
                // re-check, so guest reactions to the settlements are flushed.
                await Promise.resolve();
                if (runtime.alive) runtime.executePendingJobs();
            }
            if (vm.alive) vm.dispose();
            if (runtime.alive) runtime.dispose();
        } catch (teardownErr) {
            // A WASM abort in teardown dies with this run's own module (per-execution modules,
            // 2026-08-17); nothing shared is poisoned. Logged and swallowed so a teardown
            // failure never masks the script's real result or error.
            console.warn('[extension-runtime] sandbox teardown failed; the module dies with this run:', String(teardownErr));
        }
    }
}
