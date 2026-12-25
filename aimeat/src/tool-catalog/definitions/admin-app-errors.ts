/**
 * @file src/tool-catalog/definitions/admin-app-errors.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog metadata for aimeat_admin_app_errors and aimeat_admin_app_errors_review (mcp/admin-statistics.ts): every app of the
 *   node that has uncaught page errors, for the operator, the same read as GET /v1/admin/app-errors
 *   (services/app/error-overview.ts). The owner's own view of their apps is aimeat_app_manage action
 *   `errors` without a filename.
 *   The review is POST /v1/admin/app-errors/review (services/app/error-review.ts).
 * @structure adminAppErrorsTools — the two definitions
 * @usage imported by catalog/definitions.ts into the catalog
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-23 — aimeat_admin_app_errors_review; the read puts robots' errors apart and leaves out what was reviewed.
 *   2026-12-21 — Initial (wish-appivirheisiin-selain-kirjautumistila-ja-lataamatta-j-neet-s).
 */
import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';

export const adminAppErrorsTools = [
    {
        name: 'aimeat_admin_app_errors',
        description: 'Operator-only. Where apps break on this node: every app that has uncaught page errors the operator has not marked as looked at, the one that broke last first, from the 200 most recently written error records (`limit` answers fewer apps; `truncated` says there were more). Each app gives its owner, `total` reports, `distinct` errors, `last_seen`, `url` (the owner\'s page for the app\'s errors) and `items`, the five newest errors that people\'s browsers met; `robots` holds the same for errors only robots met, with its own `total`, `distinct`, `last_seen` and `items`, and `total` and `distinct` leave them out. Each error has: message, kind, line, count, first and last seen, app versions, `browsers` (coarse labels such as "Chrome 131 · Windows · desktop", or "bot: googlebot" for a robot), `who` (signed_out, signed_in, owner, unknown: whether the page held a sign-in), `offline`, and `failed_loads` (the page\'s scripts and stylesheets that had not loaded, with HTTP status, 0 for no answer). An error whose every failed load is one of the node\'s own /v1/libs scripts is the network or the node, not the app\'s code. Errors not seen for 30 days are gone. `reviewed_apps` counts the apps left out because they were marked with aimeat_admin_app_errors_review and have had no error since. No visitor\'s personal data is in it. The same data as GET /v1/admin/app-errors. Returns an operator-role error for non-operators.',
        caller: 'operator', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: App Errors', readOnlyHint: true },
        scope: 'operator:admin',
        // On `admin`: Where apps break on this node: every app with page errors, newest first.
        surfaces: ['admin'],
        input: {
            limit: { type: 'number', required: false, description: 'The most apps to answer, the one that broke last first (1 to 200, default 200).' },
        },
    },
    {
        name: 'aimeat_admin_app_errors_review',
        description: 'Operator-only. Mark one app\'s page errors as looked at, so the app leaves the operator\'s list (aimeat_admin_app_errors and the Applications page) and comes back only when an error is seen after the mark. The app owner\'s own error list is not changed. Use it after the operator has looked at the app\'s errors or says so. Give `owner` and `app` as the list gives them, and `until`: the app\'s `last_seen` from the list you read, so that an error that arrived after your read still shows. Answers `{ owner, app, reviewed_at }`; NOT_FOUND when no errors are kept for the app. The same as POST /v1/admin/app-errors/review. Returns an operator-role error for non-operators.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Mark App Errors Reviewed', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'operator:admin',
        // On `admin`: the write beside the read above.
        surfaces: ['admin'],
        input: {
            owner: { type: 'string', required: true, description: 'The app\'s owner, as the list gives it.' },
            app: { type: 'string', required: true, description: 'The app\'s filename, as the list gives it, for example shop.html.' },
            until: { type: 'string', required: false, description: 'The app\'s last_seen from the list you read (ISO 8601). Left out: now.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
