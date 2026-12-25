/**
 * @file sdk-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The registry entry of aimeat-rows.js, an app's client for one row space of an organism
 *   workspace. The node has served the library since 2026-08-29 (routes/libs.ts) and the Classic
 *   specification names it in its row-space section, but it had no pack, so GET /v1/library-packs,
 *   GET /v1/libs, the Libraries page, the Atelier specification's library list and the usage count
 *   (services/dependency-map.ts reads the registry's include paths) did not name it. Its own file
 *   because library-packs/sdk.ts holds one spread per area.
 * @structure ROWS_PACKS
 * @usage Spread into SDK_PACKS by library-packs/sdk.ts.
 * @version-history
 *   v1.1.0 - 2026-12-25 - The version of a row on append, and changedSince on read (aimeat-rows 1.1.0).
 *   v1.0.0 - 2026-12-19 - Initial: the pack of the library as it is served. No library changed.
 */
import type { LibraryPack } from './types.js';

export const ROWS_PACKS: LibraryPack[] = [
  {
    id: 'aimeat-rows',
    kind: 'sdk',
    category: 'core',
    title: 'Workspace rows (a group\'s log or register)',
    description: 'Append rows to one row space of an organism workspace and read them back in pages with indexed filters: an event log, an audit trail, readings, a large register. The rows belong to the group and are charged to the workspace, never to one member\'s memory',
    url: '/v1/libs/aimeat-rows.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-auth.js"></script>', '<script src="{{BASE_URL}}/v1/libs/aimeat-rows.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.rows',
    example: 'await AIMEAT.rows.append(orgId, ws, \'event\', { kind: \'order\', at: new Date().toISOString() }, { rowId: \'order-\' + id });',
    aiDoc: 'THE CALLS, WITH THEIR ARGUMENTS AND ANSWERS (every refusal throws an Error with the node\'s message and err.code): append(orgId, ws, space, body, { rowId?, occurredAt?, expectedUpdatedAt? }) → { written, row_ids, pruned, revisions_kept, updated_at: { <rowId>: time } } for one row, and append(orgId, ws, space, null, { rows: [{ body, rowId?, occurredAt? }] }) for many, at most 500 in one call; read(orgId, ws, space, { limit?, since?, until?, changedSince?, order? (\'desc\' | \'asc\'), cursor?, where? }) → { space, namespace, rows: [{ rowId, occurredAt, createdAt, updatedAt, createdBy, updatedBy, body, bytes }], cursor, indexed }; stats(orgId, ws, space) → { rows, bytes, oldest, newest, lastWriteAt }, without reading a row. WHEN: what a group ACCUMULATES or keeps in large numbers (an audit trail, an event log, sensor readings, received messages, a register of thousands of licences, customers or products) goes in a row space of an organism workspace, not in a memory record that grows or gets rewritten. One person\'s own data stays in AIMEAT.data, and rows every user of ONE app reads go in the app\'s own space (AIMEAT.appSpace.rows, pack aimeat-app-space). TWO APPROVALS OPEN ONE SPACE: an admin of the organism names the app in the space\'s definition (`objectTypes[]` with `backing: "rows"` and `apps: ["owner/filename"]`), and the person approves the `organism:rows` scope at sign-in, which the page declares in `<meta name="aimeat-scopes" content="memory:read memory:write organism:rows">`. Then the app appends to and reads that one space while the person is an active member of the organism. Nothing else on the organism opens through this scope: no other space, no records, no documents. A space that does not name the app answers 403 with a sentence that says so: show that sentence and tell the person which organism admin can name the app; do not hide it. WRITING: body is one JSON object; when the space has a schema, the node checks every row of the call before it writes any. occurredAt is when the event happened (ISO 8601; the write time when left out). rowId is your own stable id for anything that may be sent twice: an append with a rowId the space already holds replaces that row, so a retry does not duplicate, and when another writer wrote the earlier content the node keeps it as a revision (`revisions_kept`). A row is never edited in place by any other call of this library. TWO PEOPLE ON ONE ROW: give expectedUpdatedAt the updatedAt the row was read with, or null for a row that must not be there yet; when somebody wrote it meanwhile nothing is written and the call throws with err.code VERSION_CONFLICT, so read the row and make the change again. For records an app edits, AIMEAT.data.model() with "rows": true does all of that. pruned counts the rows a space with a retention window removed to stay under it. READING: rows come by occurredAt, newest first unless order is \'asc\'; since and until are ISO times on occurredAt; where takes one value per indexed field (`{ where: { kind: "order" } }`), the answer\'s `indexed` names those fields, and a filter on a field the space does not index is refused with its name. cursor is set when there is more: pass it back unchanged for the next page. LIMITS, each set by the node\'s operator: rows per workspace, megabytes of rows per organism and the size of one row; a refusal names the limit it reached. Record the space in the app\'s data map as `where: "organism-rows"`.',
    changelog: [
      { version: '1.1.0', date: '2026-12-25', summary: 'append takes expectedUpdatedAt, the version a row was read at, and answers updated_at; read takes changedSince, the rows written at or after a moment. Additive.' },
      { version: '1.0.0', date: '2026-08-29', summary: 'Initial: append, read and stats on one organism row space the app is named in, with the organism:rows scope.' },
    ],
    interviewTriggers: ['event log', 'audit trail', 'audit log', 'activity log', 'readings', 'sensor data', 'register', 'large table', 'append-only', 'tapahtumaloki', 'rekisteri'],
    sizeEstimate: '~4KB',
    status: 'preview',
    modelTier: 'needs-doc',
    promptGroup: 'core',
    promptTrack: 'atelier',
    promptLine: '- aimeat-rows.js — one row space of an organism workspace from the app: append rows and read them back in pages with indexed filters, for a group\'s event log, audit trail, readings or large register (`AIMEAT.rows`)',
  },
];
