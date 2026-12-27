/**
 * @file .dependency-cruiser.cjs
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The layering rules of this codebase, as rules rather than as prose.
 *
 *   WHY A TOOL RATHER THAN ANOTHER SCRIPT. Three of the eight custom ESLint rules in eslint-rules/
 *   are import-boundary rules written by hand: no-storage-in-mcp, no-express-in-service and
 *   no-adhoc-extension-ctx. Each is about a hundred lines of AST walking to answer "may this file
 *   reach that one", which is the one question a dependency graph answers for free. Those rules stay
 *   where they are — they carry seeded exemption lists and they report inside the editor, which this
 *   does not — and what goes here is what they cannot see: layer direction across the whole tree,
 *   import cycles, and modules nothing reaches.
 *
 *   WHAT IS DELIBERATELY NOT HERE. The extension, cortex and app namespaces are a RUNTIME boundary:
 *   an app calls a cortex method through `AIMEAT.data`, which is a global at run time and not an
 *   import, so no import graph can see the rule. public/ is out of scope for the same kind of reason
 *   — it has no build step and resolves its own absolute paths through the importmap in spa.html,
 *   which check:importmap already reads.
 * @structure forbidden — one rule per boundary, each with the comment that says what it protects
 * @usage
 *   cd aimeat && pnpm check:deps          # the gate
 *   cd aimeat && pnpm deps:graph          # the same graph as an SVG, to look at
 *   cd aimeat && pnpm deps:baseline:shrink   # remove the baseline entries a fix made stale
 * @version-history
 *   v1.6.0 — 2026-12-27 — The paths of phase 4 of the folder boundaries: services/data-map-record/,
 *     services/organism-transfer/, and two technical folders the foundation may import, consent-audit/ (the
 *     audit line and its buffer) and skill-record/ (the errors of a skill read or write).
 *   v1.5.0 — 2026-12-27 — foundation-imports-no-area-folder: the 32 files that stay directly in
 *     services/ import no area folder. Today's imports are in the baseline.
 *   v1.4.1 — 2026-12-26 — internal-files-stay-in-their-folder reads internal/ of a sub-folder too.
 *   v1.4.0 — 2026-12-26 — Folder boundaries inside services/: place-is-below-organism-and-workspace,
 *     workspace-does-not-import-organism, internal-files-stay-in-their-folder and
 *     operations-are-for-the-surfaces. An `import type` counts in all four. The last one has today's
 *     bypasses in the baseline; the other three have none.
 *   v1.3.2 — 2026-12-25 — The comments of no-circular and no-circular-type-only say what the two rules
 *     miss, and that scripts/check-import-cycles.ts holds run-time cycles at 0. No rule changed.
 *   v1.3.1 — 2026-11-21 — no-circular's comment carries the fix for a new storage method file's
 *     cycle (`this: HasDb`), which docs/pitfalls.md §89 held until then.
 *   v1.3.0 — 2026-11-04 — routes-do-not-import-the-mcp-server, with no baseline entry: the 23 routes
 *     that imported mcp/index.ts for the resource events import services/resource-events.ts
 *     (codebase analysis 2026-11-03, item D-b).
 *   v1.2.0 — 2026-11-04 — no-circular takes run-time cycles only (error); type-only cycles are
 *     no-circular-type-only (warn). A stale baseline entry fails check:deps
 *     (codebase analysis 2026-11-03, item D-a).
 *   v1.1.0 — 2026-10-05 — The exclude is anchored, so the connector's MCP tools are read; four layer
 *     rules (services and mcp do not import routes, services do not import mcp, mcp does not import
 *     the cli) with today's edges in the baseline; a warning for a server module src/index.ts never
 *     reaches (secaudit 2026-10, M1). tool-catalog-is-a-bottom-layer: the catalog moved from
 *     src/mcp/catalog/ to src/tool-catalog/ and imports nothing above utils/ (M4).
 *   v1.0.0 — 2026-09-04 — Initial.
 */
module.exports = {
    forbidden: [
        {
            name: 'shared-dispatch-has-no-cli-runtime',
            comment: 'Credential stores and shell setup belong to the CLI adapter, not node dispatch.',
            severity: 'error',
            from: { path: '^src/(tool-dispatch/|services/node/(invoke|capabilities)[.]ts$)' },
            to: { path: '^src/(cli|routes)/', dependencyTypesNot: ['type-only'] },
        },
        {
            name: 'manifest-is-transport-independent',
            comment: 'The shared extension builder belongs below routes and CLI adapters.',
            severity: 'error',
            from: { path: '^src/services/extension/manifest[.]ts$' },
            to: { path: '^src/(routes|cli|mcp)/', dependencyTypesNot: ['type-only'] },
        },
        {
            name: 'no-circular',
            comment:
                'A cycle means neither module can be understood, tested or moved without the other. '
                + 'This rule reports a cycle whose every edge exists at run time: those are the ones that '
                + 'load in an order, so a top-level call in one of their files can read a const of another '
                + 'before it is set. IT DOES NOT FIND THEM ALL. dependency-cruiser reports ONE path per '
                + 'edge, and when that path passes an `import type`, the edge goes to no-circular-type-only '
                + 'also when a second path back is run-time all the way. On 2026-12-25 this rule reported 0 '
                + 'cycles while 191 files were in one. The check that holds run-time cycles at 0 is '
                + '`pnpm check:import-cycles` (scripts/check-import-cycles.ts): it removes the type-only '
                + 'imports first and then looks for cycles. A green result here says nothing about cycles.',
            severity: 'error',
            from: { path: '^src' },
            to: { circular: true, viaOnly: { dependencyTypesNot: ['type-only'] } },
        },
        {
            name: 'no-circular-type-only',
            comment:
                'A cycle that closes through an `import type` compiles away and cannot fail at load '
                + 'time, so it is a warning, not an error, and a new one passes the gate. Until 2026-11-04 '
                + 'both kinds shared one rule, and 215 of its 238 entries were of this kind, which hid the '
                + '23 that matter. dependency-cruiser reports ONE path per edge, so an edge that also sits '
                + 'on a run-time cycle can be reported here and not by no-circular. On 2026-11-04 none was; '
                + 'on 2026-12-25 191 files were in a run-time cycle and no-circular reported none of their '
                + 'imports. So a warning of this rule is no proof that the cycle is type-only: '
                + '`pnpm check:import-cycles` answers that. '
                + 'A NEW storage provider method file that writes `import type { SqliteStorage } from '
                + "'../index.js'` (or PostgresKyselyStorage) makes index.ts -> methods/x.ts -> index.ts, as "
                + 'the older method files do. These methods only touch this.db, so say so instead: '
                + '`interface HasDb { db: Database.Database }` on SQLite, `interface HasDb { db: Kysely<DB> }` '
                + 'on Postgres, and `this: HasDb` on each method. On Postgres `db` is a getter that returns '
                + 'the open transaction, so the ambient transaction stays intact.',
            severity: 'warn',
            from: { path: '^src' },
            to: { circular: true, via: { dependencyTypes: ['type-only'] } },
        },
        {
            name: 'storage-is-the-bottom',
            comment:
                'The storage layer answers questions and never asks the layers above it one. A '
                + 'provider that reaches back into a route or a service cannot be swapped, which is '
                + 'the whole point of having two of them.',
            severity: 'error',
            from: { path: '^src/storage' },
            to: {
                path: '^src/(routes|services|mcp|cli)',
                // A type crosses no layer at run time: `import type { AppAiPosture }` compiles away,
                // and moving those two shapes out of services/ would be a rename with no behaviour in
                // it. What this rule is for is a storage provider importing a FUNCTION from above,
                // which is a decision living in the wrong layer.
                dependencyTypesNot: ['type-only'],
            },
        },
        {
            name: 'place-is-below-organism-and-workspace',
            comment:
                'services/place/ holds what an organism and a workspace both ask: who owns it, who may '
                + 'read or write it, its AI rules, the reader of its meta records. It imports neither of '
                + 'them, so both can use it and they need nothing from each other for a rights check. An '
                + '`import type` counts too: the shape belongs in place/ when place/ needs it.',
            severity: 'error',
            from: { path: '^src/services/place/' },
            to: { path: '^src/services/(organism|workspace)/' },
        },
        {
            name: 'workspace-does-not-import-organism',
            comment:
                'An organism holds workspaces, so services/organism/ may use services/workspace/ and '
                + 'never the other way. What both need goes to services/place/. An `import type` counts.',
            severity: 'error',
            from: { path: '^src/services/workspace/' },
            to: { path: '^src/services/organism/' },
        },
        {
            name: 'internal-files-stay-in-their-folder',
            comment:
                'A file under services/<folder>/internal/, or internal/ of one of its sub-folders, is imported '
                + 'by files of that service folder only. A '
                + 'user outside takes one of the folder\'s public files, and when none answers the need, '
                + 'the function moves to a public file on purpose. $1 is the importing file\'s own '
                + 'services/<folder>, or the file itself when it lies directly in services/.',
            severity: 'error',
            from: { path: '^src/(services/[^/]+|[^/]+)' },
            to: { path: '^src/services/.+/internal/', pathNot: '^src/$1/' },
        },
        {
            name: 'operations-are-for-the-surfaces',
            comment:
                'A file under operations/ of services/organism/ or services/workspace/ is one whole '
                + 'operation for a route, an MCP tool or the CLI: it checks the caller and then acts. '
                + 'Another service imports the public files in the folder\'s root. An organism operation '
                + 'may run a workspace operation, because an organism holds workspaces; its export and '
                + 'import are in services/organism-transfer/. Today\'s other '
                + 'imports are in the known-violations baseline, which may only shrink.',
            severity: 'error',
            from: { path: '^src/services/([^/]+)', pathNot: '^src/services/organism(-transfer)?/' },
            to: { path: '^src/services/(organism|workspace)/operations/', pathNot: '^src/services/$1/' },
        },
        {
            name: 'foundation-imports-no-area-folder',
            comment:
                'The files that lie directly in services/ and are named here are the foundation: nearly '
                + 'every area imports them, so an area folder they import is a dependency of nearly '
                + 'everything. They import each other, utils/, storage/ and the technical folders named '
                + 'in pathNot. When one of them needs something of an area, the area passes it in or '
                + 'registers it, or the shared part moves to a technical folder. Today\'s imports are in '
                + 'the known-violations baseline, which may only shrink.',
            severity: 'error',
            from: {
                path: '^src/services/('
                    + 'access-guard|audience|cache|caller-context|caller-facts|closed-node-level|'
                    + 'content-defaults|dependency-map|display-prefs|email|encryption|ephemeral-claims|'
                    + 'event-bus|federation|invitations|mail-gate|notify|once-only-step|operators|'
                    + 'permission-ask|process-lease|rate-buckets|record-cas|resource-events|scheduler|'
                    + 'schema-validator|security-incident|service-records|signed-node-request|skills|stats|'
                    + 'webhook-dispatcher'
                    + ')[.]ts$',
            },
            to: {
                path: '^src/services/[^/]+/',
                pathNot: '^src/services/('
                    + 'compression|config|consent-audit|db|email|erasure|file-store|file-text|headless|hooks|isolation|'
                    + 'key-reencrypt|ledger|live|mailbox|mcp|node|notifications|page|process|quota|realtime|'
                    + 'record|request|schema-lock|scope|secret|secret-shares|seed|seo|signals|site|'
                    + 'skill-record|'
                    + 'stored-files|table-file|upload'
                    + ')/',
            },
        },
        {
            name: 'service-takes-the-caller-not-the-request',
            comment:
                'A service takes the caller, not an Express request, so a second surface can call it. '
                + 'This is the import half of eslint-rules/no-express-in-service.js: that rule reads '
                + 'the parameter types, this one refuses the import that makes them reachable.',
            severity: 'error',
            from: { path: '^src/services', pathNot: 'src/services/(extension/ctx|http)' },
            to: { dependencyTypes: ['npm'], path: '^express$' },
        },
        {
            name: 'routes-do-not-import-the-cli',
            comment:
                'The CLI is a client of this node, not a part of it: it talks over HTTP and MCP like '
                + 'any other agent. A route reaching into src/cli means a capability exists on one '
                + 'road and not the other, which is the drift check:mcp-tools was written for.',
            severity: 'error',
            from: { path: '^src/routes' },
            to: { path: '^src/cli' },
        },
        {
            name: 'services-do-not-import-routes',
            comment:
                'A service is what every surface calls; a route is one surface. A service reaching '
                + 'into a route makes the other surfaces depend on HTTP code (secaudit 2026-10, M1). '
                + 'Today\'s edges are the known-violations baseline and may only shrink.',
            severity: 'error',
            from: { path: '^src/services' },
            to: { path: '^src/routes', dependencyTypesNot: ['type-only'] },
        },
        {
            name: 'services-do-not-import-mcp',
            comment: 'The same direction for the MCP surface (secaudit 2026-10, M1).',
            severity: 'error',
            from: { path: '^src/services' },
            to: { path: '^src/mcp', dependencyTypesNot: ['type-only'] },
        },
        {
            name: 'routes-do-not-import-the-mcp-server',
            comment:
                'mcp/index.ts assembles the whole MCP server (every tool group; its static reach was '
                + '1921 of 3632 modules on 2026-11-03). Until 2026-11-04, 23 routes imported it only '
                + 'to emit a resource event, which lives in services/resource-events.ts, so a unit '
                + 'test of any of those routes loaded more than half the node. A route that needs '
                + 'something from the MCP layer imports the leaf module that holds it.',
            severity: 'error',
            from: { path: '^src/routes/' },
            to: { path: '^src/mcp/index[.]ts$', dependencyTypesNot: ['type-only'] },
        },
        {
            name: 'mcp-does-not-import-routes',
            comment:
                'An MCP tool calls the service a route calls, never the route (one capability, one '
                + 'implementation; .claude/rules/backend.md). Secaudit 2026-10, M1.',
            severity: 'error',
            from: { path: '^src/mcp' },
            to: { path: '^src/routes', dependencyTypesNot: ['type-only'] },
        },
        {
            name: 'mcp-does-not-import-the-cli',
            comment:
                'The CLI is a client of this node. The node\'s MCP surface reaching into it means a '
                + 'capability lives in the client (secaudit 2026-10, M1; mcp/contacts.ts did, through a shim).',
            severity: 'error',
            from: { path: '^src/mcp' },
            to: { path: '^src/cli', dependencyTypesNot: ['type-only'] },
        },
        {
            name: 'no-orphans',
            comment:
                'A module nothing imports is either dead or was meant to be wired up and never was. '
                + 'Warn rather than error: a type-only module and an entry point both read as orphans.',
            severity: 'warn',
            from: {
                orphan: true,
                pathNot: [
                    '[.]d[.]ts$',
                    '^src/index[.]ts$',
                    '^src/types/',
                    // The program of a worker thread: sandbox-thread.ts starts it by its URL.
                    '^src/services/extension/sandbox-thread-entry[.]ts$',
                ],
            },
            to: {},
        },
        {
            name: 'tool-catalog-is-a-bottom-layer',
            comment:
                'The tool catalog (names, descriptions, input shapes, scopes) is read by the node MCP, '
                + 'the connector and the shared dispatch, so it imports nothing above utils/: a catalog '
                + 'that imports a service drags that service into the CLI (secaudit 2026-10, M4). It '
                + 'lived under src/mcp/ until 2026-10-05.',
            severity: 'error',
            from: { path: '^src/tool-catalog/' },
            to: {
                path: '^src/(routes|services|mcp|cli|storage|auth|tool-dispatch|commerce|middleware)/',
                // The data map's spec string: a leaf that imports one type and nothing else.
                pathNot: '^src/services/data-map-record/data-map-types[.]ts$',
                dependencyTypesNot: ['type-only'],
            },
        },
        {
            name: 'reachable-from-the-node',
            comment:
                'A server module the node never loads from src/index.ts is dead or wired by a path no '
                + 'graph sees (a dynamic import with a computed name). no-orphans misses a module that '
                + 'is imported only by other unreachable modules, such as a forwarding file nobody '
                + 'loads (secaudit 2026-10, M1). The CLI, the browser bundles and the type files have '
                + 'entry points of their own.',
            severity: 'warn',
            from: { path: '^src/index[.]ts$' },
            to: {
                path: '^src/',
                pathNot: ['^src/(cli|static|types|generated)/', '/__tests__/', '[.]d[.]ts$', '^src/index[.]ts$',
                    '^src/services/extension/sandbox-thread-entry[.]ts$'],
                reachable: false,
            },
        },
        {
            name: 'not-to-dev-dep',
            comment:
                'Production code importing a devDependency: it works locally and is missing from the '
                + 'published package, where it fails on the first request that reaches the line.',
            severity: 'error',
            from: { path: '^src', pathNot: '[.]spec[.]ts$|[.]test[.]ts$' },
            to: { dependencyTypes: ['npm-dev'] },
        },
        {
            name: 'no-deprecated-core',
            comment: 'A Node core module that Node itself has deprecated.',
            severity: 'error',
            from: {},
            to: { dependencyTypes: ['core'], path: '^(punycode|domain|constants|sys|_linklist|_stream_wrap)$' },
        },
    ],
    options: {
        // A baseline entry the code no longer produces fails the gate. The baseline "may only
        // shrink" was a convention until 2026-11-04, and 18 fixed entries had stayed in it, each a
        // free pass for the same edge to come back. Remove them with `pnpm deps:baseline:shrink`.
        baseline: { staleEntriesSeverity: 'error' },
        doNotFollow: { path: 'node_modules' },
        // Anchored: the unanchored form `(^|/)(test|tools|scripts)/` also matched
        // src/cli/connect/mcp/tools/, so 58 connector tool files were never read (secaudit 2026-10, M1).
        exclude: { path: '^(test|tools|scripts)/' },
        tsConfig: { fileName: 'tsconfig.json' },
        tsPreCompilationDeps: true,
        enhancedResolveOptions: { exportsFields: ['exports'], conditionNames: ['import', 'require', 'node', 'default'] },
        reporterOptions: {
            dot: { collapsePattern: 'node_modules/(@[^/]+/[^/]+|[^/]+)' },
            archi: { collapsePattern: '^(src/[^/]+)' },
        },
    },
};
