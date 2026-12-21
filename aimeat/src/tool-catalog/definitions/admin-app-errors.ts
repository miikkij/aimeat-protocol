/**
 * @file src/tool-catalog/definitions/admin-app-errors.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog metadata for aimeat_admin_app_errors (mcp/admin-statistics.ts): every app of the
 *   node that has uncaught page errors, for the operator, the same read as GET /v1/admin/app-errors
 *   (services/app/error-overview.ts). The owner's own view of their apps is aimeat_app_manage action
 *   `errors` without a filename.
 * @structure adminAppErrorsTools — the one definition
 * @usage imported by catalog/definitions.ts into the catalog
 * @version-history
 *   2026-12-21 — Initial (wish-appivirheisiin-selain-kirjautumistila-ja-lataamatta-j-neet-s).
 */
import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';

export const adminAppErrorsTools = [
    {
        name: 'aimeat_admin_app_errors',
        description: 'Operator-only. Where apps break on this node: every app that has uncaught page errors, the one that broke last first, from the 200 most recently written error records (`limit` takes fewer; `truncated` says there were more). Each app gives its owner, `total` reports, `distinct` errors, `last_seen`, `url` (the owner\'s page for the app\'s errors) and its five newest errors: message, kind, line, count, first and last seen, app versions, `browsers` (coarse labels such as "Chrome 131 · Windows · desktop", or "bot: googlebot" for a robot), `who` (signed_out, signed_in, owner, unknown: whether the page held a sign-in), `offline`, and `failed_loads` (the page\'s scripts and stylesheets that had not loaded, with HTTP status, 0 for no answer). An error whose every failed load is one of the node\'s own /v1/libs scripts is the network or the node, not the app\'s code. No visitor\'s personal data is in it. The same data as GET /v1/admin/app-errors. Returns an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: App Errors', readOnlyHint: true },
        scope: 'operator:admin',
        // On `admin`: Where apps break on this node: every app with page errors, newest first.
        surfaces: ['admin'],
        input: {
            limit: { type: 'number', required: false, description: 'The most error records to read, the most recently written first (1 to 200, default 200).' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
