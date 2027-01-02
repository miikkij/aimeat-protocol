/**
 * @file check-registry.mjs
 * @description Canonical read-only checks for check:fast, audit reports and SARIF.
 * @version-history
 *  - 2027-01-02: check:conformance, the evidence page of the Core edition and discovery's profile_gaps are what security/core-conformance.json says, every requirement has a row, and a new met row names a test.
 *  - 2026-12-26: check:stranger-questions, a route or an MCP tool that names a thing is asked by a stranger with another account's closed thing (test/helpers/stranger/), or its answer is in security/stranger-questions/.
 *  - 2026-12-25: check:import-cycles, no file of src/ in a run-time import cycle, and the dynamic imports that close one may only fall. check:deps reported 0 such cycles while 191 files were in one.
 *  - 2026-12-25: check:mcp-others-text, every catalog tool states the class of its answer (othersText), and the class agrees with what the tool takes.
 *  - 2026-12-25: check:suite-hygiene also counts the tests that return before their assertion and the assertions that accept a success and a refusal alike; both stand at zero.
 *  - 2026-12-25: `reach` on check:field-reach and check:test-types: the files each one reads. A plain check:fast runs a slow check when the change holds such a file; field-reach was red in 46 of the 90 red CI runs before it, and nothing local ran it.
 *  - 2026-12-20: check:migration-expand, a Postgres migration from 0171 on only expands the schema, so the previous release's code keeps working while both versions serve; a contraction comes one release later in a file with a `-- contract:` line.
 *  - 2026-12-20: check:docs-a11y, the repository's Markdown has alt text on every image and no heading that skips a level (ACCESSIBILITY.md).
 *  - 2026-12-20: check:invariants in AUDIT_CHECKS is marked slow, and pnpm ready's check:fast modes (--before-push, --slow-only, --only=) run AUDIT_CHECKS, so the five compiler gates CI runs are run before a push too.
 *  - 2026-12-17: check:page-scan-patterns, no regular expression on the app publish and serve code paths reads past a tag from every unclosed `<meta`/`<script` or runs lazily to a closing literal; bounded ones in security/page-scan-patterns-baseline.json.
 *  - 2026-12-16: check:locale-keys-used, every literal t() key under public/ is in locales/en.json; check:jwt-session-row, a token minted with a session id writes its session row in the same function; check:test-types (slow, githubOnly), so CI runs the test typecheck that only `pnpm gate` ran before.
 *  - 2026-12-16: check:json-text-compare, no test under test/ compares two values as JSON text when an object can be on either side (PostgreSQL reorders a JSONB value's keys); sameJson in test/helpers/same-json.ts instead.
 *  - 2026-12-15: check:mail-mint-routes (slow), a route a caller with no credential reaches that sends mail or mints a credential or a session asks three questions (deactivated, two-step, a limiter), or the skip is listed in security/mail-mint-routes.json.
 *  - 2026-12-15: check:test-readbacks, Rule 2b in the registered E2E suites: no new write asserted done without a read-back, and no new refused write without a later read (security/test-readback-baseline.json).
 *  - 2026-12-14: check:mcp-test-calls asks a second question: every tool run to a successful result in an E2E test, and a write tool read back (security/tool-result-exemptions.json).
 *  - 2026-12-14: check:load-dependent-timing, no production code under src/ inflates in 16 KB steps, reads a ZIP entry through yauzl's own inflate, charges a work budget with the wall clock, or runs a synchronous loop until a wall-clock deadline.
 *  - 2026-12-14: check:unit-clock-bounds, no unit test asserts an upper bound on real elapsed time (a work counter, thread CPU time or fake timers instead).
 *  - 2026-12-14: check:atomic-writes-lists (slow), a record taken from a list read and written back without its version (security/atomic-write-list-baseline.json).
 *  - 2026-11-27: check:ui-library is no longer `slow`, so the plain check:fast runs it (about 30 s). A view that starts to use a catalogued class makes facts.generated.ts stale; the plain run stayed green and `pnpm ready` refused the work 12 minutes later (Jouni, 2026-11-27).
 *  - 2026-11-22: check:quotes, no tracked file quotes the developer's own words; check:picture-words reads the Markdown a person or an AI reads too.
 *  - 2026-11-22: check:app-catalog leaves FAST_CHECKS with the old /app-catalog.html and its build script.
 *  - 2026-11-21: check:single-entry reads public/ too and holds eight silent-drop rules (docs/pitfalls.md §9, 76 and 79 deleted; §12, 58, 81, 107 and 124 shrunk); check:field-reach reports a connector or CLI parameter no route reads (`unread:`, §44 shrunk).
 *  - 2026-11-21: check:scope-words, a scope word added to an MCP tool or REST route that already exists needs a keep-working step new in the same change, or a written reason (docs/pitfalls.md §119, now deleted).
 *  - 2026-11-21: check:overrides, a dependency override's value stays inside one major (docs/pitfalls.md §59, now deleted).
 *  - 2026-11-21: check:no-nul, no raw NUL byte in tracked source text under src/, test/, scripts/ and public/ (docs/pitfalls.md §69, now deleted).
 *  - 2026-11-21: check:css-facts (an undefined custom property without a fallback, an .ak- root in two kit sheets, a phone view pinned to the page; docs/pitfalls.md §4, §36, §125) and check:env-names (the AIMEAT_* names the node's start-time warning knows, §23).
 *  - 2026-11-20: check:app-ref, an app's name and its `.html` file are related only in src/services/app-record/app-ref.ts.
 *  - 2026-11-20: check:feature-reach, every MCP tool, served library and seeded package is named in docs/AIMEAT-Feature-List.md, the capability list an AI reads (feature-documentation.md row 5).
 *  - 2026-11-20: check:partial-defaults, no zod .partial() in src/ or public/: a partial-update schema is patchOf() (src/utils/zod-patch.ts), because .partial() keeps the defaults and a PATCH reset the fields it left out (docs/pitfalls.md §127, now deleted).
 *  - 2026-11-19: `githubOnly: true` on check:field-reach, the CodeQL pass (793 s of the slow eight's 1527 s). `pnpm ready` runs every other check here before it pushes (check:fast --before-push, about three minutes); the CodeQL pass stays on GitHub.
 *  - 2026-11-19: check:feature-list, every section of the feature list was read against the code it describes, and every promise of a refusal or a limit it makes is held by a test.
 *  - 2026-11-15: `slow: true` on the eight checks that took 1527 of 2158 s of check time on a quiet laptop (check:field-reach alone 793 s, the CodeQL measurement). check:fast skips them on a workstation and runs them in CI and on `pnpm ready`'s branch, so the one local run before ready takes about three minutes, not eighteen.
 *  - 2026-11-15: check:picture-words, no new door, road, way in, machine room or showroom in the string literals of src/ and public/ or the visible text of the HTML pages (the locale files have check:locales).
 *  - 2026-11-15: check:design-language-publish, the node copy of skill aimeat-design-language is the repository copy as last published (decision P7 of the instruction audit).
 *  - 2026-11-14: check:find-fields, every find field is one the autofill guard sees (type="search" or data-find); Edge on Android wrote the sign-in name into the App Catalog search.
 *  - 2026-11-10: check:owner-agent-reads, the direct getAgentsByOwner calls in src/services/ may only fall (performance work, architecture item 1).
 *  - 2026-11-10: check:blocked-names, no served file's address is blocked by EasyList, EasyPrivacy or uBlock Origin's Privacy list (EasyPrivacy's `/fingerprint.js^` took the admin page down on 2026-11-09).
 *  - 2026-11-15: check:suite-hygiene, six per-suite counts that may only fall: own test harness, inline device flow, inline MCP OAuth, loose refusals, length past 800 lines, ESLint errors (E2E report of 2026-11-15, section 5).
 *  - 2026-12-26: check:folder-pairs, two folders of src/services/ that import each other; since 2026-12-27 of src/routes/, src/mcp/ and public/views/ too, with no list of allowed pairs.
 *  - 2026-11-05: check:services-flat, the number of flat files in src/services/ may only fall (codebase analysis 2026-11-03, item D-h).
 *  - 2026-11-04: check:pooler-safe, no session advisory lock and no LISTEN outside the event bus's own connection (codebase analysis 2026-11-03, item HA stage 3).
 *  - 2026-11-04: check:family-index, the classification index exports no file that reaches a module importing the family back (codebase analysis 2026-11-03, item D-g).
 *  - 2026-11-04: check:process-local, module-level runtime state and timers as a shrink-only list (codebase analysis 2026-11-03, HA stage 1).
 *  - 2026-11-04: check:verb-parity, the writing verbs of one route path name the same guards or the difference is listed (codebase analysis 2026-11-03, B4).
 *  - 2026-12-11: check:first-copy-reads, a key listed across holders is read from the copy that counts, not the first row (security/first-copy-reads-baseline.json).
 *  - 2026-12-30: check:openapi-limits, every field of a request body has a size in the contract the node checks bodies against (security review portion 98).
 *  - 2026-11-01: check:it-adoption, every page of the IT adoption package was read against the code it describes, and the settings and tools it names exist.
 *  - 2026-11-01: check:datapackage-pointer-reads, a data package's audience is read from the service's record, not from latest.json (secaudit2026oct31w2).
 *  - 2026-10-27: check:string-bounds (every Zod string bounded, zero allowed) and check:write-validation (writing routes read their body through a schema; seeded ratchet).
 *  - 2026-10-23: check:unbounded-lists also refuses a Postgres take-first read without LIMIT 1 (aimeat.io stalled on one that day).
 *  - 2026-10-20: check:unbounded-lists (QA audit P7-10) and check:storage-conformance (P4-09), two ratchets seeded from today's code.
 *  - 2026-10-20: check:unit-ports, a unit test uses port 0 and never a fixed one (three red CI runs in the week from 2026-10-12).
 *  - 2026-10-18: check:atomic-writes, a read of a record followed by an unconditional write of the same key.
 *  - 2026-10-18: check:browser-libs, the two browser client libraries' route parameters as a shrink-only list.
 *  - 2026-10-18: check:python-shapes and check:python-daemon, the Python package against the node's schemas and the connector.
 *  - 2026-10-18: check:audience-badge, every view that shows the owner their content draws the AudienceBadge (plan doc-mvcn6c7e4e5q, V6.4).
 *  - 2026-10-16: check:posture-defaults (invariants 8 and 10) and check:own-node-backend (a suite's own node follows the run's backend) (QA audit S10-05, P1-02).
 *  - 1.20.0 (2026-10-16): check:mcp-test-calls, the ratchet on catalog MCP tools no E2E suite calls (QA audit W27); check:denial-coverage also asks every authenticated route for a refusal test (W29, P3-08).
 *  - 1.19.1 (2026-10-16): check:silent-catch's label names what it now holds: src/static per file and per shape, and every exemption counted with its reason (W25).
 *  - 1.19.0 (2026-10-11): check:doc-links, a served string never sends its reader to a repository docs/ file.
 *  - 1.18.0 (2026-10-11): lint, the pre-commit hook's cached ESLint, so the 800-line file limit refuses the gate and not only the commit after it.
 *  - 1.17.0 (2026-10-11): check:package-scripts, every package.json script points at a tracked file and an existing script.
 *  - 1.16.0 (2026-10-11): check:config-tab, the admin Config tab against the schema, the English locale and the code that reads the settings.
 *  - 1.15.0 (2026-10-05): check:storage-file-parity, the SQLite methods files mirror the Postgres ones (secaudit 2026-10, M8).
 *  - 1.14.0 (2026-10-05): check:single-entry, a password check, an account deletion and an operator check each through their one function.
 *  - 1.13.0 (2026-10-01): check:peer-paths, every federation peer writer and reader says on what proof.
 *  - 1.12.0 (2026-09-29): check:classification-reach, stored content reaches a caller through the classification reader.
 *  - 1.11.0 (2026-09-28): check:skill-evals, a changed skill with an eval suite waits for the developer's run-or-skip.
 *  - 1.10.0 (2026-09-26): check:migration-hashes, a migration file on main never changes.
 *  - 1.9.0 (2026-09-26): check:identity-shortening, an identity is cut to an account name only in utils/gaii.ts.
 *  - 1.8.0 (2026-09-24): check:supply-chain, the CI workflows and the local model files.
 *  - 1.7.0 (2026-09-24): check:shape-tokens, a component sheet reads the theme's shape values.
 *  - 1.6.0 (2026-09-24): check:theme-tokens, theme.css holds tokens only.
 *  - 1.5.0 (2026-09-23): check:ui-library, the component catalogue held to the sheets and modules.
 *  - 1.4.0 (2026-09-18): check:prompt-refs, agent-facing text held to the catalogue and the routes.
 *  - 1.3.0 (2026-09-14): check:field-reach, the REST-only record field ratchet.
 *  - 1.2.1 (2026-09-13): check:viewport also holds the library-packs registry to the manifests.
 *  - 1.2.0 (2026-09-13): Hold the always-loaded instruction size and every path rule's globs.
 *  - 1.1.0 (2026-09-13): Refuse new copies of the shared poster shapes.
 *  - 1.0.0 (2026-09-08): A4: share the CI check registry with audit consumers.
 */
/**
 * What makes a plain check:fast run check:field-reach, from the repository root: the files that declare a
 * route, a tool, a CLI command, a record type or a schema, the contract, and the check's own scripts and
 * exemptions. The check reads all of src/, and this list is narrower on purpose. In the 205 pushes to
 * main up to 2026-12-25 the check turned red 13 times: this list held a file of all 13 and matched 103
 * pushes, and all of src/ matched 144. What it misses CI finds after the push.
 */
export const FIELD_REACH_TRIGGERS = [
    /^aimeat\/src\/(?:routes|mcp|tool-dispatch|tool-catalog|cli|models|schemas)(?:\/(?!.*(?:__tests__\/|\.test\.ts$)).*)?\.(?:ts|js|mjs)$/,
    /^openapi\.yaml$/,
    /^aimeat\/scripts\/(?:check-field-reach\.ts|inventory\/)/,
    /^aimeat\/security\/field-reach-exemptions\.json$/,
];

/** What check:test-types reads: the test tree, the source and the scripts whose types it uses, and its counts. */
export const TEST_TYPES_INPUTS = [
    /^aimeat\/(?:src|test|scripts)\/.*\.m?ts$/,
    /^aimeat\/(?:tsconfig(?:\.tests)?\.json|security\/test-types-baseline\.json)$/,
];

/** Whether `file`, from the repository root, is one of `inputs`. */
export const reaches = (inputs, file) => inputs.some(r => r.test(file));

export const FAST_CHECKS = [
    { script: 'typecheck:audit-tests', label: 'Architecture regression tests use the current typed contracts', slow: true },
    { script: 'check:docs', label: 'Documentation catalog, links, data syntax and help copies agree' },
    { script: 'check:docs-a11y', label: 'The Markdown people read on GitHub: every image has alt text, no heading skips a level' },
    { script: 'check:importmap', label: 'Importmap ↔ imports in sync' },
    { script: 'check:find-fields', label: 'Every find field is one the autofill guard sees' },
    { script: 'check:blocked-names', label: 'No served file name is one a content blocker blocks' },
    { script: 'check:prompt-groups', label: 'Every prompt group has a translated heading on the admin page' },
    { script: 'check:profile-tabs', label: 'Every profile tab reachable from the menu' },
    { script: 'check:crew-defs', label: 'Shipped crew definitions match the runtime\'s rules' },
    { script: 'check:config-coverage', label: 'Every setting reachable in the admin Config tab' },
    { script: 'check:config-tab', label: 'The Config tab: every section indexed, every setting named and read, lists and numbers consistent' },
    { script: 'check:no-max-tokens', label: 'No max_tokens caps on AI calls' },
    { script: 'check:partial-defaults', label: 'No zod .partial(): a partial update is patchOf(), which keeps no defaults' },
    { script: 'check:openapi', label: 'openapi.yaml parses + refs resolve' },
    { script: 'check:openapi-routes', label: 'The contract and the code name the same routes' },
    { script: 'check:skill-reviews', label: 'Every skill was read against the code it describes, and that code has not changed since' },
    { script: 'check:skill-evals', label: 'A skill with an eval suite that changed has the developer\'s decision: eval run or skipped' },
    // Instruction audit 2026-11-14, decision P7: the repository copy of aimeat-design-language is
    // the source, and the node copy had drifted five commits behind it with nothing to say so.
    { script: 'check:design-language-publish', label: 'The node copy of skill aimeat-design-language is the repository copy, published and recorded' },
    { script: 'check:it-adoption', label: 'Every page of the IT adoption package was read against the code it describes, that code has not changed since, and the settings and tools it names exist' },
    { script: 'check:feature-reach', label: 'Every MCP tool, served library and seeded package is named in the feature list, the capability list an AI reads' },
    { script: 'check:feature-list', label: 'Every section of the feature list was read against the code it describes, that code has not changed since, and every promise of a refusal or a limit is held by a test' },
    { script: 'check:everything', label: 'everything.json ↔ docs/AIMEAT-Feature-List.md in sync' },
    { script: 'check:conformance', label: 'The Core evidence page and discovery\'s open list ↔ security/core-conformance.json, and a met requirement names its test' },
    { script: 'check:changelog', label: 'Landing change log parses + newest first' },
    { script: 'check:sdk', label: 'SDK-libs dist ↔ sources in sync' },
    { script: 'check:atelier', label: 'Atelier look matrix — every preset × palette × mode' },
    { script: 'check:atelier-parts', label: 'Atelier parts list ↔ the components\' own JSDoc' },
    { script: 'check:lib-reference', label: 'Library reference ↔ the sign-in, data and language libraries\' own comments' },
    { script: 'check:living-nodes', label: 'Living node vocabulary ↔ the node modules\' own JSDoc' },
    { script: 'check:mcp-tools', label: 'MCP tool surface/handler parity' },
    { script: 'check:mcp-schemas', label: 'MCP tool input-schema parity' },
    { script: 'check:mcp-others-text', label: 'Every MCP tool says whether its answer can hold text another account wrote, so the answer is marked as data' },
    // Wish wish-vertailutarkistus-python-paketin-ja-liittimen-kahdennuksille (2026-10-18): the Python
    // package and the connector are written twice, and nothing compared them.
    { script: 'check:python-shapes', label: 'The Python offer and signal builders name every node schema field, or the difference is listed; the pytest fixture is fresh' },
    { script: 'check:python-daemon', label: 'The Python daemon and aimeat connect agree on loopback routes, node REST routes and MCP tool names, or the difference is listed', slow: true },
    { script: 'check:browser-libs', label: 'The portal services and the app libraries call no new route with different parameters; the list only shrinks' },
    { script: 'check:plain-language', label: 'Plain language for the messages a person hears' },
    { script: 'check:poster-shapes', label: 'Design-language shapes live in poster.css, not in view sheets' },
    { script: 'check:ui-library', label: 'Every interface part is in the component catalogue, and its facts are fresh' },
    { script: 'check:theme-tokens', label: 'theme.css holds tokens only; every page that links it links the shell block' },
    { script: 'check:shape-tokens', label: 'A component sheet reads the theme\'s shape values, never a corner, frame, shadow or letter case of its own' },
    { script: 'check:dialogs', label: 'One dialog for the site: no hand-rolled overlay, backdrop or role="dialog" box' },
    { script: 'check:css-facts', label: 'No custom property read without a fallback that nothing defines, no .ak- root in two kit sheets, no phone view pinned to the page' },
    { script: 'check:env-names', label: 'The list of AIMEAT_* names the node warns against at start is the repository\'s' },
    { script: 'check:viewport', label: 'Cortex pack integrity: embed + VERSION constants + registry versions' },
    { script: 'check:ai-disclosure', label: 'AI disclosure gates: one LLM path, one publish path, labels intact', slow: true },
    // Plan doc-mvcn6c7e4e5q, V6.4: each view printed its kind's stored word for who can read a thing.
    { script: 'check:audience-badge', label: 'Every view that shows the owner their content says who can read it with the AudienceBadge' },
    { script: 'check:locales', label: 'Language files agree with en.json' },
    { script: 'check:picture-words', label: 'No new picture word in the strings of the code or the Markdown a person reads' },
    { script: 'check:quotes', label: 'No tracked file quotes the developer\'s own words' },
    { script: 'check:licenses', label: 'Licences allowed, every served file accounted for' },
    { script: 'check:notices', label: 'Third-party notices match the tree' },
    { script: 'check:protocol-versions', label: 'Protocol versions declared vs current' },
    { script: 'check:supply-chain', label: 'CI and model images: third-party code runs pinned, and never beside a secret or a write token' },
    { script: 'check:route-scopes', label: 'Route authorization gates' },
    { script: 'check:scope-words', label: 'A scope word added to an existing MCP tool or route comes with the step that keeps earlier agents working' },
    { script: 'check:stranger-questions', label: 'Every route and tool that names a thing is asked by a stranger in a suite, or says why not' },
    { script: 'check:denial-coverage', label: 'Every suite asks what a second principal gets, and every authenticated route has a refusal test' },
    // QA audit 2026-10, W27: 138 of 431 catalog MCP tools were named by no E2E suite, so a handler's
    // own access check could be removed with every suite green. The list may only shrink.
    { script: 'check:mcp-test-calls', label: 'Every MCP tool is called by an E2E suite and run to its result, a write tool read back, or listed with a reason; both lists only shrink' },
    // Rule 2b over the old suites (2026-12-15): six agents added 909 missing reads; the rest is listed.
    { script: 'check:test-readbacks', label: 'A write a test asserts done is read back, and a refused write is followed by a read; the list of old rows only shrinks' },
    { script: 'check:suite-ports', label: 'No two E2E suites write down the same port' },
    { script: 'check:unit-ports', label: 'No unit test listens on, connects to or names as dead a fixed port' },
    // Wish wish-ep-vakaiden-testien-juurisyy-kelloon-sidotut-aikarajat-pois- (2026-12-14): millisecond
    // bounds on the wall clock went red only in the parallel unit run, and were the largest flaky class.
    { script: 'check:unit-clock-bounds', label: 'No unit test asserts an upper bound on real elapsed time' },
    // Wish wish-tarkistus-luokalle-load-dependent-timing (2026-12-14): the PDF and ZIP readers' 16 KB
    // inflate and the classification budget on the wall clock passed alone and failed under load.
    { script: 'check:load-dependent-timing', label: 'No production code lets its result or budget depend on how busy the machine is: inflate steps, ZIP entry reads, work budgets and work loops' },
    // Wish wish-tarkistus-luokalle-jsonb-key-order-text-compare (2026-12-16): e2e-help and
    // e2e-refusals-ai-3 compared JSON text, and PostgreSQL's JSONB key order turned them red.
    { script: 'check:json-text-compare', label: 'No test compares two values as JSON text when an object can be on either side; sameJson instead' },
    // Security review portion 23, decision f (2026-12-17): eleven app page readers had a pattern that
    // read from every unclosed `<meta`, `<script` or `<!--` to the end of a page a publisher chose.
    { script: 'check:page-scan-patterns', label: 'No regular expression on the app publish and serve code paths scans a page in more than linear time; bounded ones are listed (security/page-scan-patterns-baseline.json)' },
    // Pitfall review 2026-12-16 (docs/pitfalls.md §5): t() shows the raw key when en.json lacks it,
    // and common.remove had been the tooltip of every removable tag with no label of its own.
    { script: 'check:locale-keys-used', label: 'Every literal t() key a page asks for exists in locales/en.json' },
    // Pitfall review 2026-12-16 (docs/pitfalls.md §21): device authorization and ecosystem apps each
    // minted a token with a session id and no row, so the owner's Delete could not revoke it.
    { script: 'check:jwt-session-row', label: 'A token minted with a session id has its session row written in the same function, so revocation reaches it' },
    // Wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli (2026-10-27): about 370
    // Zod strings had no length limit, and 46 of about 790 writing routes checked their body by schema.
    { script: 'check:string-bounds', label: 'Every Zod string under src/ has a length limit from models/input-limits.ts' },
    { script: 'check:openapi-limits', label: 'Every field of every JSON request body in openapi.yaml has a type and a size' },
    { script: 'check:write-validation', label: 'Every writing route that reads a body checks it with a schema, or is listed; the list only shrinks' },
    { script: 'check:unbounded-lists', label: 'No new storage list without a bound, no new whole-table read, and no Postgres take-first read without LIMIT 1; the list only shrinks' },
    { script: 'check:process-local', label: 'No new module-level runtime state or timer without a process-local marker and a baseline entry; the list only shrinks' },
    { script: 'check:pooler-safe', label: 'No session advisory lock in src/, and LISTEN only on the event bus\'s own connection, so a connection pooler stays possible' },
    { script: 'check:storage-conformance', label: 'No new storage repository without a two-provider case, and the methods those cases call only rise' },
    { script: 'check:outbound-fetch', label: 'Outbound fetch goes through safeFetch' },
    // 2026-10-01, after the peer-registration incident: who writes a federation peer, and who trusts
    // its url or key, each with the proof it relies on (security/peer-paths.json).
    { script: 'check:peer-paths', label: 'Every federation peer writer and reader says on what proof' },
    // QA audit 2026-10-16, S10-05: invariants 8 and 10 had no check, and .env.example, the code
    // defaults and the start-up self-check disagreed in four places.
    { script: 'check:posture-defaults', label: '.env.example, the code defaults and the start-up self-check agree; the default agent scopes hold no powerful scope' },
    // QA audit 2026-10-16, P1-02 and W11: a suite's own node follows the run's backend, and the
    // suites that still start a SQLite node of their own are counted and may only fall.
    { script: 'check:own-node-backend', label: 'A suite that starts its own node follows the run\'s backend, or is listed with its reason' },
    { script: 'check:suite-hygiene', label: 'E2E suites: own harness, inline sign-in flows, loose refusals, length and lint errors may only fall; no test passes without its assertion' },
    { script: 'check:trusted-keys', label: 'Server-trusted memory keys are guarded, and each exemption says why' },
    // From the September 2026 audit's check of the fixes: a visitor from another node is named
    // `alice@their-node`, and a cut at the '@' anywhere in src/ made it the local account `alice`.
    { script: 'check:identity-shortening', label: 'An identity is cut to an account name only by localAccountName or localAccountOf' },
    // 2026-11-20: about forty places added or removed `.html` on an app name each in its own way, and
    // the endpoints that did neither refused `lifecycle-central` for `lifecycle-central.html`.
    { script: 'check:app-ref', label: 'An app name and its .html file are related only in services/app-record/app-ref.ts' },
    // Secaudit2026oct31w2, after round 10: a data package read decided on the latest.json pointer an
    // app can rewrite, twice; its audience comes from the service's record.
    { script: 'check:datapackage-pointer-reads', label: 'A data package\'s audience is read from the service\'s record, never from latest.json, beyond the listed reads' },
    // Secaudit 2026-10, C1, C2 and C7: a security decision with a function of its own is made only
    // through it; the hand copies left are counted per file and may only fall.
    { script: 'check:single-entry', label: 'A password check, an account deletion and an operator check each go through their one function, and nothing new drops part of the work without a word (a second task writer, a router missing when its flag is off, a request without the session)' },
    // Codebase analysis 2026-11-03, B4: the writing verbs of one route path name the same guards, or
    // the difference is listed with its reason (d1f37bb4a: PUT refused what DELETE allowed).
    { script: 'check:verb-parity', label: 'The writing verbs of one route path name the same guards, or the difference is listed with its reason' },
    // TARGET-082: stored content reaches a caller only through a loader that takes a classification
    // reader, or through a listed read that says why it is the node's own.
    { script: 'check:classification-reach', label: 'Every content read passes the classification reader or is listed with its reason' },
    // Wish wish-tarkistus-ei-atomiselle-kirjoitukselle-uudessa-koodissa (2026-10-18): the version
    // condition existed and new code wrote without it, sixteen times, most on money routes.
    { script: 'check:atomic-writes', label: 'No code reads a record and writes the same key back without a version condition, beyond the listed ones; the list only shrinks', slow: true },
    // Security review 2026-12-13, portion 6, C4 to C6: a record taken from a list read and written
    // back without its version, which check:atomic-writes does not see.
    { script: 'check:atomic-writes-lists', label: 'No code takes a record from a list read and writes it back without a version condition, beyond the listed ones; the list only shrinks', slow: true },
    // Round "Tiimin tietuekopiot ja poistetun pääsy" (2026-12-11): eleven readers took the first copy of
    // a key several identities hold, after the readers of the copy that counts existed.
    { script: 'check:first-copy-reads', label: 'No code takes the first holder\'s copy of a key listed across holders, beyond the listed ones; the list only shrinks' },
    { script: 'check:storage-parity', label: 'Owner-scoped tables are in both deletion cascades' },
    // The storage parity check asks whether a table with an owner column is in the cascade. This one asks
    // every table, every column that can name a person and every reserved memory key for an answer (2027-01-02).
    { script: 'check:data-stores', label: 'Every table, name column and reserved memory key has its row in the register of data stores' },
    // Secaudit 2026-10, M8: claimScheduledFire lived in postgres-kysely/methods/schedules.ts and in
    // sqlite/methods/federation-oauth.ts, so a fix in one provider could not find its twin.
    { script: 'check:storage-file-parity', label: 'A storage method lives in the methods file of the same name in both providers' },
    // From round 6 of the September 2026 security work: the runner records only a migration file's
    // name, so a file changed after main had it left databases with two results under one name.
    { script: 'check:migration-hashes', label: 'A migration file on main never changes, and a new one is listed in the same commit' },
    // A deploy without a gap runs the new version's migrations while the old version still serves on
    // the same database (wish-node-prerequisites-for-a-deploy-of-aimeat-io-without-a-gap).
    { script: 'check:migration-expand', label: 'A new migration only expands the schema; a contraction comes one release later, in a file that says so' },
    { script: 'check:ext-entrypoints', label: 'Extension sandbox entry points use the shared context builder' },
    { script: 'check:shared-impl', label: 'MCP tools call what REST calls' },
    { script: 'check:surface-focus', label: 'The v2 surfaces are still projections' },
    { script: 'check:deps', label: 'No new layer inversion (run-time import cycles: check:import-cycles)', slow: true },
    // Codebase analysis 2026-11-03, D-g: an index over the classification family made 54 cycles in
    // October; check:deps sees such a cycle only after a module imports the index.
    { script: 'check:family-index', label: 'A family index exports no file that reaches a module importing the family back' },
    // Codebase analysis 2026-11-03, D-h: src/services/ grew 66 % in four weeks, half of it in the
    // top level. The flat-file count may only fall; new service code goes in a domain folder.
    { script: 'check:services-flat', label: 'No new flat file in src/services/, src/routes/ or src/config-*.ts: new code goes in a domain folder' },
    // 265 pairs of service folders imported each other on 2026-12-26: neither can be changed without
    // the other. A rule of dependency-cruiser judges one import and cannot ask about the way back.
    { script: 'check:folder-pairs', label: 'No two folders of src/services/, src/routes/, src/mcp/ or public/views/ import each other' },
    // dependency-cruiser reports one path per import, and a path through an `import type` hid the
    // run-time one: on 2026-12-25 check:deps reported 0 run-time cycles while 191 files were in one.
    { script: 'check:import-cycles', label: 'No file in a run-time import cycle, and no new dynamic import that closes one' },
    { script: 'check:owner-agent-reads', label: "An owner's agent list is read through loadOwnerAgents, once per read scope; the direct calls only fall" },
    { script: 'check:sse-parity', label: 'An agent writes, and the open page hears about it' },
    { script: 'check:imports-tracked', label: 'Every relative import points at a tracked file' },
    { script: 'check:package-scripts', label: 'Every package.json script points at a tracked file and an existing script' },
    { script: 'check:overrides', label: 'Every dependency override stays inside one major: no open >= value' },
    { script: 'check:no-nul', label: 'No raw NUL byte in tracked source text, so grep reads every file as text' },
    // The pre-commit hook's own lint, cached. Without it a file past the 800-line limit passed the
    // gate and was refused at the commit that followed, twice on 2026-10-11.
    { script: 'lint', label: 'ESLint as the pre-commit hook runs it: the 800-line file limit and every other lint error' },
    { script: 'check:copied-logic', label: 'No decision is written out on two sides' },
    { script: 'check:doc-counts -- --strict', label: 'The counts this project states about itself' },
    { script: 'check:instructions', label: 'What every session loads stays small, and every path rule names real files' },
    { script: 'check:scope-parity', label: 'One permission word, every door' },
    // From the instruction review of 2026-09-18: production's manual documented routes deleted
    // three weeks earlier, and every structural check was green because none reads the prose.
    { script: 'check:prompt-refs', label: 'What an agent is told names only tools and routes that exist' },
    // From the docs audit of 2026-10-11: the handbooks, a tool description, the Boards page and the
    // connect prompt sent their reader to repository docs/ files no route serves.
    { script: 'check:doc-links', label: 'Served text links no repository file the node does not serve' },
    // Built on 2026-09-03 for exactly this axis and wired into nothing until 2026-09-14, when an
    // agent's company update dropped organism_id in silence: REST took the field and MCP did not.
    { script: 'check:field-reach', label: 'A record field REST can set, an agent can set too, and a tool parameter is read by its route', slow: true, githubOnly: true, reach: FIELD_REACH_TRIGGERS, plainArgs: '--if-installed' },
    // About 100 s and a 12 GB heap: tsc over src/ and test/ together (docs/pitfalls.md §26). Until
    // 2026-12-16 only a command nobody ran had it, and 128 test
    // files had gained 317 type errors by then. CI runs it after the push, and a plain check:fast when the change reaches it.
    { script: 'check:test-types', label: 'No test file gains a type error against the current code; the per-file baseline only shrinks', slow: true, githubOnly: true, reach: TEST_TYPES_INPUTS },
    { script: 'check:liaison-surface', label: 'Published surfaces match, and neither needs a release' },
    // About 85 s: it builds the compiler's call graph of src/ to follow each public route's handler.
    { script: 'check:mail-mint-routes', label: 'A route without a credential that mails or mints asks whether the account is deactivated, whether two-step sign-in covers it and a rate limiter, or the skip is listed with its reason', slow: true },
    // The whole-tree silent-exception pass, which until 2026-09-13 ran nowhere: the hook sees only
    // staged files and nothing else called it, so the three cleaned shapes were held at zero by
    // eslint alone and the fourth had no keeper at all.
    { script: 'check:silent-catch -- --strict', label: 'A caught error leaves a trace: no file holds more silent handlers or exemptions than before, src/static included, and every exemption gives its reason', slow: true },
];

// The five compiler invariants share one program, about 12 s. CI runs them as a step of their own, so its
// check:fast leaves them out; every run here takes them (check:open-writes turned CI red on 2026-12-20
// past a local run that did not have it).
export const AUDIT_CHECKS = [...FAST_CHECKS,
    { script: 'check:invariants', label: 'Five compiler invariants (one shared TypeScript program)' }];
