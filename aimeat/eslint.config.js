/**
 * @file eslint.config.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description ESLint flat config for AIMEAT project. Includes TypeScript-ESLint recommended
 *   rules plus custom AIMEAT rules for file headers and file size limits.
 *
 * @usage
 *   pnpm lint
 *
 * @version-history
 *   2026-11-24 — The MCP tool files refuse an indented JSON.stringify: a tool answer is compact JSON.
 *   2026-11-22 — The src/static/app-catalog/** ignore goes with the removed old app catalogue.
 *   2026-11-21 — src/ refuses req.on('close') (Express 5 fires it when the body is read); test/
 *     refuses a Host header in a fetch (aimeat/no-fetch-host-header).
 *   2026-10-16 — aimeat/no-error-object-log-field on src/ (QA audit E1-04, F5-07, S5-07).
 *   v1.0.0 — 2026-03-13 — Header added; file pre-dates header standard
 *   v1.1.0 — 2026-03-13 — Added custom aimeat plugin (file-header, max-file-lines)
 *   v1.2.0 — 2026-06-05 — Ignore src/generated/** (Prisma clients, openapi types)
 *   v1.3.0 — 2026-06-19 — Lint public/ (frontend); ignore vendored frontend dirs;
 *     defer no-undef to tsc (tsconfig.frontend.json checkJs) for browser globals
 */

import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import aimeatPlugin from './eslint-rules/index.js';
import vitestPlugin from '@vitest/eslint-plugin';

/** What `no-restricted-syntax` refuses in every file under src/. */
const SRC_RESTRICTED_SYNTAX = [{
  // `/[ \t]+$/`, `/-+$/`: from every character of a run the engine looks for the end of the text again, so
  // the time grows with the square of the longest run, and 100,000 spaces in one line held the node's
  // only thread for seconds in a dozen places (security review portion 98, V6). Not refused: slashes
  // (utils/trailing-slashes.ts; an address is at most some hundred characters where it comes in), a
  // run of digits, and a class with \s, whose three users cut the text first.
  selector: "Literal[regex.pattern=/(^|\\|)(\\[(?![^\\]]*\\\\s)[^\\]]+\\]|(?!\\\\\\u002f|\\\\d)\\\\?[^\\\\()\\]])\\+\\$$/]",
  message: 'This pattern takes time by the square of the longest run in the text. Use trimEndOf or trimOf (src/utils/trim-end.ts), or trimEnd() for white space.',
}, {
  // A worker thread's resourceLimits do not contain an out-of-memory: a worker that reaches its
  // heap limit can abort the whole process (Node 24.22, measured 2026-11-14). A memory-limited
  // worker is a ContainedWorker, which runs it in a child process of its own.
  selector: "Property[key.name='resourceLimits']",
  message: 'A worker that reaches resourceLimits can abort the whole node. Use ContainedWorker (src/services/isolation/contained-worker.ts), which runs the worker in a child process.',
}, {
  // On Express 5 a request emits `close` once its body has been read, which is usually before the
  // handler's first await returns, so a listener on it never hears the client leave. A streamed
  // model answer kept running to nobody this way (routes/chat.ts, 2026-09-08; agui.ts and
  // llm-proxy.ts until 2026-11-21). The response's close is the event that means the connection went.
  selector: "CallExpression[callee.type='MemberExpression'][callee.object.name=/^req(uest)?$/][callee.property.name=/^(on|once|addListener|prependListener|prependOnceListener)$/][arguments.0.value=/^(close|aborted)$/]",
  message: "On Express 5 the request's `close` fires when its body has been read, often before this listener exists, so it never hears the client leave. Listen on the response: res.on('close', () => { if (!res.writableEnded) controller.abort(); }), registered before the first await when the work before it can take time.",
}, {
  // Express has decoded a path parameter already. A second decodeURIComponent throws on a value that
  // holds a plain `%`, and 69 routes answered 500 to it (security review portion 98, 2026-12-30).
  selector: "CallExpression[callee.name='decodeURIComponent'] MemberExpression[object.object.name=/^_?req(uest)?$/][object.property.name='params']",
  message: 'Express has already decoded req.params, and decodeURIComponent throws on a plain %. Read the parameter with routeText(req.params.x) (src/utils/uri-decode.ts).',
}];

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      // The SPA's module bundles: build output (scripts/bundle-spa.mjs; gitignored).
      'public/bundle/**',
      // test/** was ignored until 2026-08-15, so "zero warnings, every rule an error" described
      // src/ and public/ and nothing else — the 241 E2E suites and 142 unit files were linted by
      // nothing at all. The E2E test-quality audit measured 591 findings behind that line. It is
      // lifted; the override block at the bottom of this file says which rules apply there and
      // which are deliberately off.
      'test/docker/**',
      'test/fixtures/**',
      // src/static is not our source EXCEPT the SDK-libs migration sources (real, JSDoc-typed
      // ESM under src/static/sdk-libs/, which we DO lint — 800-line + header rules apply). Keep
      // everything else under src/static ignored, and ignore the generated dist bundles.
      'src/static/*.js',
      'src/static/sdk-libs/dist/**',
      'src/generated/**',
      // kysely-codegen output (the typed DB schema) — generated, do not lint.
      'src/storage/providers/*/db-types.ts',
      // Vendored / generated frontend bundles — not our source.
      'public/lib/**',
      'public/cortex-bundled/**',
      'public/samples/**',
    ],
  },
  {
    plugins: {
      aimeat: aimeatPlugin,
    },
    rules: {
      // Cleaned to zero on 2026-07-13 and ratcheted to 'error'. The Prisma storage provider
      // keeps 3 documented per-line disables (dynamic dual client); everything else is typed.
      '@typescript-eslint/no-explicit-any': 'error',
      // Cleaned to zero on 2026-07-13 and ratcheted to 'error' — unused imports/vars/params
      // now fail the pre-commit hook + CI instead of accumulating. Unused args prefixed with `_`.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],

      // Custom AIMEAT rules
      // file-header cleaned to zero on 2026-07-13 and ratcheted to 'error' — every source
      // file must carry a header, enforced by the pre-commit hook + CI.
      'aimeat/file-header': 'error',
      // Cap raised 500→800 and ratcheted to 'error' on 2026-07-13 once every source file
      // was brought under 800 (large routes/services/views/storage-providers split into
      // sibling modules). New files over 800 now fail the pre-commit hook + CI.
      'aimeat/max-file-lines': ['error', { max: 800 }],

      // The sandbox capability object comes from services/extension/internal/ctx.ts. Four roads used to build
      // it by hand and each copy was missing a different guard: no memory quota on the scheduler, a
      // bare fetch instead of safeFetch on the same road, no paywall and no per-call debit ceiling
      // over MCP. Straight to 'error' with no ratchet, because the four offenders were fixed in the
      // same change that added this rule (August 2026 audit, step 4).
      'aimeat/no-adhoc-extension-ctx': 'error',

      // One capability, one implementation, whatever the interface. These two are the rule made
      // enforceable: an MCP tool may not talk to storage itself, and a service may not take an
      // Express request — which is what made canManageInstalledExt unreachable from MCP while
      // being the correct check all along. Both carry a seeded exemption list that only shrinks.
      'aimeat/no-storage-in-mcp': 'error',
      'aimeat/no-express-in-service': 'error',

      // Language, regional format and time zone are three settings and a person mixes them freely.
      // The formatter that reads all three existed; what was missing was anything stopping the next
      // call site from writing its own, and there were thirty of them by 2026-09-12, five saying
      // en-GB and one en-US for the same reader. Straight to 'error' with a four-file allowlist and
      // no backlog, because the sweep that emptied it shipped in the same set of commits — a seeded
      // list here would forgive precisely what the rule is for.
      'aimeat/no-raw-locale-format': 'error',

      // A caught error must be rethrown with its cause attached, not replaced by a fresh one that
      // loses the original. Already 'error' for public/ since 2026-07-13; extended to src/ as part
      // of the silent-exception cleanup, since `{ cause }` is what makes a rethrown error traceable.
      'preserve-caught-error': 'error',
    },
  },
  {
    // ── Silent-exception cleanup: ratchet by area ───────────────────────────────────────────────
    // A swallowed error costs most where a WRITE or an identity decision is at stake: the caller
    // reads the absence value as "nothing to do here" and reports success. That is exactly how an
    // extension upsert came to answer `200 success:true` over code it never wrote (2026-07-26).
    //
    // The whole SERVER side is cleaned to zero and enforced. Two treatments were used: a handler that
    // suppresses a real failure logs it (carrying the author's own comment as the message, so the
    // reason why it was thought safe is what an operator reads when it was not), and a handler where
    // the throw is expected control flow — "not a valid JWT, try the refresh path", "not JSON, store
    // as string" — carries a disable stating that.
    //
    // The browser side (public/, src/static/) is enforced separately below: it has no `logger`, and
    // its idioms differ, so it gets its own treatment rather than being forced into this one.
    files: ['src/**/*.ts'],
    rules: {
      'aimeat/no-silent-catch': 'error',
      // A caught error is logged through errorFields(err): JSON writes an Error object as {}, and 33
      // calls had lost their reason that way (QA audit E1-04). Straight to 'error': the 33 were
      // converted in the same change.
      'aimeat/no-error-object-log-field': 'error',
      'no-restricted-syntax': ['error', ...SRC_RESTRICTED_SYNTAX],
    },
  },
  {
    // A tool answer is read by a model, and a client counts every character of it against the limit
    // of one answer (src/models/answer-budget.ts). Indentation was 19 to 36 % of the answers measured
    // on 2026-11-24, in 350 serializations that each wrote `null, 2`. A later block replaces the
    // rule's options for its files, so the two selectors of src/ are repeated here.
    files: ['src/mcp/**/*.ts', 'src/cli/connect/mcp/tools/**/*.ts', 'src/cli/connect/mcp/resources.ts', 'src/tool-dispatch/**/*.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...SRC_RESTRICTED_SYNTAX, {
        selector: "CallExpression[callee.object.name='JSON'][callee.property.name='stringify'][arguments.2]",
        message: 'A tool answer is written as compact JSON: JSON.stringify(value). Indentation is characters the model pays for and the client counts against the limit of one answer (src/models/answer-budget.ts).',
      }],
    },
  },
  {
    // The browser SPA. There is no server logger here, and printing every suppressed failure would
    // destroy a signal this project measures against: Rule 1b verification treats a clean console as
    // evidence. So the frontend records them instead — public/js/swallowed.js keeps a bounded buffer,
    // readable at any time with AIMEAT_SWALLOWED() and echoed to the console only under ?debug=1.
    // Browser idioms where the throw IS the answer (storage blocked, no user gesture, a cache entry
    // that is not JSON) carry a disable saying so.
    files: ['public/**/*.js'],
    rules: {
      'aimeat/no-silent-catch': 'error',
      // Session state has ONE source in the frontend: public/js/services/auth.js (and the
      // useSession() hook over it). Reaching into window.AIMEAT.auth directly opts out of the
      // service's guarantee that a session it hands you has not already been signed out — which is
      // how the header came to render the notification bell next to a "Sign In" button (2026-08-07).
      // The service itself carries a file-level disable; see the rule's header for the full story.
      'aimeat/no-direct-auth': 'error',
    },
  },
  {
    // The no-build frontend in public/ is type-checked by tsconfig.frontend.json (checkJs),
    // which detects undefined names with full type info. eslint's no-undef can't see the
    // browser/SDK globals (window, document, AIMEAT, …) and would only flood with false
    // positives that tsc already covers — defer it to tsc.
    files: ['public/**/*.js', 'public/**/*.d.ts'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'no-undef': 'off',
      // Preact uses the same hook contract as React, so these rules apply. Warn-level for now
      // (gradual adoption) — surfaces missing/incorrect effect deps and hook-ordering issues.
      // rules-of-hooks + exhaustive-deps cleaned to zero on 2026-07-13 and ratcheted to
      // 'error'. Intentional mount/[key] effects carry a documented per-line disable with
      // justification; genuine missing deps were added (stable values / useCallback-wrapped).
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      // Legacy-frontend findings surfaced when lint coverage was extended to public/
      // (2026-06-19). Cleaned to zero on 2026-07-13 and ratcheted to 'error' so new
      // occurrences fail the pre-commit hook + CI instead of silently accumulating.
      'no-useless-escape': 'error',
      'preserve-caught-error': 'error',
      'no-useless-assignment': 'error',
    },
  },
  {
    // The served SDK libraries (src/static/sdk-libs/) are browser ESM, type-checked by
    // tsconfig.sdk.json (checkJs). As with public/, eslint's no-undef can't see the browser/SDK
    // globals (window, document, speechSynthesis, MediaRecorder, AIMEAT, …) and would only flood
    // with false positives tsc already covers — defer it to tsc. dist/ bundles are ignored above.
    files: ['src/static/sdk-libs/**/*.js'],
    rules: {
      'no-undef': 'off',
      // These libs are ported browser code that uses the classic `var self = this` closure idiom
      // in prototype methods / event callbacks (e.g. aimeat-tunnel's WebSocket client). Allow it.
      '@typescript-eslint/no-this-alias': 'off',
    },
  },
  {
    // ── The test tree ────────────────────────────────────────────────────────────────────────
    // Linted from 2026-08-15. Three rules are OFF here rather than fixed, and each is a decision
    // rather than an oversight:
    //   no-explicit-any    — 2317 occurrences, almost all `catch (err: any)` and response-body
    //                        casts in suites that talk HTTP to a live server and have no generated
    //                        types for the envelope. Fixing them is a separate, mechanical change;
    //                        leaving them ON would bury the rules below under noise, which is the
    //                        reason this whole tree stayed unlinted.
    //   file-header        — 101 occurrences. The newer suites do carry headers and should keep
    //                        doing so, but making it an error today blocks every edit to an old one.
    //   max-file-lines     — 27 occurrences. An E2E suite is a linear script; splitting one to sit
    //                        under the cap moves assertions away from the setup that explains them.
    // What IS enforced is the part that decides whether a test can fail at all.
    files: ['test/**/*.ts'],
    plugins: { vitest: vitestPlugin },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      'aimeat/file-header': 'off',
      'aimeat/max-file-lines': 'off',

      // A test whose body contains no assertion cannot fail. The plugin normally recognises a test
      // block by resolving `test`/`it` to a vitest import, and the E2E harness declares its own
      // `async function test(name, fn)` locally — so the rule stays silent here unless it is told
      // the name. `additionalTestBlockFunctions` is that instruction, and it is the whole reason
      // this works on a hand-rolled harness at all.
      //
      // Do NOT pass `assertFunctionNames`. The plugin's default is ["expect", "assert"] — already
      // this repo's E2E assertion name — and the option REPLACES the default rather than extending
      // it, so naming `expect` alone silently stops counting every `assert()` in the E2E tree.
      //
      // Warn, not error: measured at 94 hits, of which ~54 are setup-shaped blocks (register, login,
      // seed). Those are true positives by the rule's definition and not defects; the honest fix is
      // to assert the setup's own result — `assert(token, 'login returned a token')` — because a
      // silently-undefined token today surfaces as a cascade of confusing failures later.
      'vitest/expect-expect': ['warn', { additionalTestBlockFunctions: ['test'] }],

      // undici drops a Host header without a word, so a fetch that sets one tests the default host.
      // e2e-companies did for months (docs/pitfalls.md §19). An error from the start: no suite does it.
      'aimeat/no-fetch-host-header': 'error',

      // A test whose assertion accepts two different statuses cannot tell the two apart, so the
      // one it was written for is no longer proven. 373 sites measured on 2026-08-15; warn while
      // they are worked down, then error.
      'no-restricted-syntax': ['warn',
        {
          selector: "CallExpression[callee.name='assert'] > LogicalExpression[operator='||']",
          message: 'This assertion passes on either branch, so neither is proven. Assert the one status this test is about; if two are genuinely valid, say which and why in a comment and split the test.',
        },
        {
          selector: "IfStatement CallExpression[callee.name='assert']",
          message: 'An assertion inside an if can silently not run — the test then passes by not testing. Assert the condition itself, or assert unconditionally.',
        },
        {
          selector: "CallExpression[callee.name='assert'][arguments.0.type='Identifier']",
          message: 'A bare truthiness check proves the value exists, not that it is right. Assert the value.',
        },
      ],
    },
  },
);
