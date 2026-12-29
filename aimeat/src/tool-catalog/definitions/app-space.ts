/**
 * @file src/tool-catalog/definitions/app-space.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tools of an app's own space (services/app-space/): the content every user of an
 *   app shares (pictures, sounds, game data, configuration), owned by the app's owner and kept apart
 *   from anyone's personal memory. On all three surfaces: the node's MCP endpoint
 *   (src/mcp/app-space.ts), the connector MCP and the CLI dispatch
 *   (src/tool-dispatch/tool-call-defs-app-space.ts), the last two over routes/app-space.ts.
 * @structure appSpaceTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   2026-12-29 — aimeat_app_space_delete says that the apps under one ceiling keep deleted keys within it together.
 *   2026-12-29 — aimeat_app_space_delete and _usage say what is kept of the deleted keys (security review portion 92).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.3.1 — 2026-12-22 — The adopt, promote and rows texts say what an agent needs, how a copy is known
 *     and what stops a row; a full space refuses a write that adds (security review portion 30; Jouni, 2026-12-22).
 *   v1.3.0 — 2026-12-09 — aimeat_app_space_adopt: an app's content moved into its space (app space phase 5).
 *   v1.2.0 — 2026-12-08 — aimeat_app_space_usage takes by_part and side (app space phase 4).
 *   v1.1.0 — 2026-12-08 — aimeat_app_space_rows_append, _rows_read and _rows_delete: the row spaces.
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';
import { documentText } from '../../models/input-limits.js';

const APP_ID = { type: 'string' as const, required: true, description: 'The app\'s stable id, app_ followed by a UUIDv7: `stable_id` in the answer of aimeat_app_get.' };
const SIDE = { type: 'string' as const, enum: ['live', 'draft'] as const, description: '"live" (default): what the published app reads. "draft": what its preview reads, which only the app\'s builders see and which promote copies to live.' };
const KEY = { type: 'string' as const, required: true, description: 'The key, e.g. "levels.one": a letter or digit first, then letters, digits, ".", "_", ":" or "-", at most 200.' };
const PATH = { type: 'string' as const, required: true, description: 'The file\'s path, e.g. "art/ship.png": folders and a file name of letters, digits, ".", "_" and "-", joined by "/".' };

const WHAT = 'An app space holds what every user of one app shares, kept apart from anyone\'s personal memory: keys (one JSON value each, up to the value limit) and files (pictures, sounds, fonts, game data). It belongs to the app\'s owner and its collaborators work in it by their level. Who reads each part is what the app\'s data map declares for it (`space.parts`: public, signed-in, members or builders, the default). A person\'s own data in the app (a save, settings) belongs in that person\'s memory, and a team\'s data in its organism: never in the app space.';

const ROW_SPACE = { type: 'string' as const, required: true, description: 'The row space\'s name, as the app\'s data map declares it in space.rows, e.g. "scores".' };

const ROWS = 'A row space of an app space holds what the app\'s users append in their own name: a leaderboard\'s scores, a guest book\'s entries. The app\'s data map declares each one in `space.rows`: who reads it (audience), who appends (users, members or builders), what an author may do to their own row (own), one row per person (onePerUser), the fields it filters by (indexOn) and ranks by (rankBy), its schema and its limits. Erasing a person\'s account removes every row they wrote.';

export const appSpaceTools = [
    {
        name: 'aimeat_app_space_list',
        description: `${WHAT} Lists one page of the space's keys (\`kind\` "keys", under \`prefix\`) or files (\`kind\` "files", under \`folder\`), with each one's size and audience and never a value. Pages: \`limit\` (default 100, at most 500) and \`cursor\` from \`next_cursor\`. Same as GET /v1/apps/{appId}/space/keys and /files.`,
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'List App Space', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'memory:read',
        surfaces: ['agent', 'appdev'],
        input: {
            app_id: APP_ID,
            kind: { type: 'string', required: true, enum: ['keys', 'files'], description: '"keys" or "files".' },
            prefix: { type: 'string', description: 'With kind "keys": only keys that start with this.' },
            folder: { type: 'string', description: 'With kind "files": only files under this folder, e.g. "art/".' },
            side: SIDE,
            limit: { type: 'number', description: 'At most this many in one answer (default 100, at most 500).', zod: z.number().int().min(1).max(500) },
            cursor: { type: 'string', description: 'The `next_cursor` of the previous page.' },
        },
    },
    {
        name: 'aimeat_app_space_read',
        description: `${WHAT} Reads one key's value (\`key\`), or one file (\`path\`): its size, type and address, and its text when it is a text file of at most 100 kB. Same as GET /v1/apps/{appId}/space/keys/{key} and /files/{path}.`,
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Read App Space', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'memory:read',
        surfaces: ['agent', 'appdev'],
        input: {
            app_id: APP_ID,
            key: { type: 'string', description: 'The key to read. Give this or path.' },
            path: { type: 'string', description: 'The file to read. Give this or key.' },
            side: SIDE,
        },
    },
    {
        name: 'aimeat_app_space_write',
        description: `${WHAT} Writes one key: \`value\` is any JSON, at most the node's value limit; large content belongs in a file (aimeat_app_space_upload). \`expected_version\` writes only when the key is at that version (0: only when it does not exist), so two writers never lose each other's change. A value holding an API key, a token or a private key is refused with SECRET_IN_VALUE. Refused also: DRAFT_ONLY (a drafter writes side "draft"), QUOTA_EXCEEDED (the answer says which limit), VERSION_CONFLICT. Same as PUT /v1/apps/{appId}/space/keys/{key}.`,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Write App Space Key', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: {
            app_id: APP_ID,
            key: KEY,
            value: { type: 'unknown', required: true, description: 'The value: any JSON.', zod: z.union([documentText(), z.number(), z.boolean(), z.record(z.string(), z.unknown()), z.array(z.unknown())]) },
            expected_version: { type: 'number', description: 'Write only when the key is at this version; 0 when it must not exist yet.', zod: z.number().int().min(0) },
            side: SIDE,
        },
    },
    {
        name: 'aimeat_app_space_upload',
        description: `${WHAT} Stores one file. With \`content\` (UTF-8 text such as JSON, CSV or SVG, at most 1 kB) the file is stored at once. Without it, the answer is an \`upload_url\` valid for an hour: PUT the file's bytes there with its Content-Type (for example \`curl -T ship.png -H "Content-Type: image/png" "<upload_url>"\`). A file up to the node's file size limit; a text file holding a key is refused. Same as PUT /v1/apps/{appId}/space/files/{path} and POST /v1/apps/{appId}/space/upload-url.`,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Upload App Space File', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: {
            app_id: APP_ID,
            path: PATH,
            mime_type: { type: 'string', description: 'The file\'s type, e.g. "image/png". Default "application/octet-stream", or "text/plain" with content.' },
            content: { type: 'string', description: 'The whole file as text, at most 1 kB. Leave out for a larger or binary file and PUT it to the upload_url.', zod: z.string().max(1024) },
            side: SIDE,
        },
    },
    {
        name: 'aimeat_app_space_delete',
        description: `${WHAT} Deletes one key (\`key\`) or one file (\`path\`) from one side, and its room is free at once, also in a full space. A file is gone for good. The node keeps a deleted key for some days (\`deleted.kept_days\` in aimeat_app_space_usage), and the node's operator can put it back; when a side's deleted keys take more than the space itself may hold, the oldest of them go for good before their days are over, and so do the oldest across every app of the owner (or of the organism) when their deleted keys together take more than those apps may hold together; \`older_removed\` in the answer says how many went. Same as DELETE /v1/apps/{appId}/space/keys/{key} and /files/{path}.`,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Delete From App Space', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: {
            app_id: APP_ID,
            key: { type: 'string', description: 'The key to delete. Give this or path.' },
            path: { type: 'string', description: 'The file to delete. Give this or key.' },
            side: SIDE,
        },
    },
    {
        name: 'aimeat_app_space_promote',
        description: `${WHAT} Copies the draft side to the live side: the keys under \`prefix\`, the files under \`folder\`, or everything (\`only\` "keys" or "files" narrows it). It overwrites and adds and never deletes. The owner, the owner's agents and a collaborator at the publisher or full level promote; a drafter is refused DRAFT_ONLY. The answer counts \`keys\` and \`files\` copied, and \`unchanged\`, what live already held with the same content; \`more\` true (past 500 copied) means call again with the same scope, and it goes on with the rest; \`stopped\` names the item a refusal stopped at. Written in the app's audit log. Same as POST /v1/apps/{appId}/space/promote.`,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Promote App Space Draft', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: {
            app_id: APP_ID,
            prefix: { type: 'string', description: 'Only the keys that start with this.' },
            folder: { type: 'string', description: 'Only the files under this folder.' },
            only: { type: 'string', enum: ['keys', 'files'], description: 'Only keys, or only files.' },
        },
    },
    {
        name: 'aimeat_app_space_adopt',
        description: `${WHAT} Moves an app's content into its space from where an app built before the space keeps it: the files its published page loads from someone's public storage (\`/v1/pub/...\` addresses) and its aimeat-assets manifest (\`<app>.assets\` in the owner's memory). Only the owner's own storage and the storage of the owner's own agents are taken; another person's files are listed in \`not_taken\`, and so are the owner's files you may not read: a file that is not public needs storage:read and the owner's leave (its visibility "owner", a consent, or memory:read-as-owner), and the owner can run the move in person. Three actions. "plan" reads and writes nothing: each source with its files, bytes, target folder, audience and the page addresses that would change; show it to the person before the copy. "copy" (needs memory:write too) copies the files into the LIVE side (skipping a file already copied with the same content), declares each folder in the data map's space.parts (public when every file was public, else builders), copies the manifest to the space key "assets" with its addresses rewritten, and writes a DRAFT of the page with only the old addresses replaced; it never publishes, and when the app already has a draft it leaves it and answers the replacements. \`more\` true means call copy again. "release" (needs storage:write) deletes the originals a copy recorded, only those whose copy is in the live space with the same content, and is refused STILL_NAMED while the published page still names them. Only the owner and the owner's agents run it. Written in the app's audit log. Same as GET /v1/apps/{appId}/space/adopt, POST /v1/apps/{appId}/space/adopt and POST /v1/apps/{appId}/space/adopt/release.`,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Move App Content Into Its Space', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: {
            app_id: APP_ID,
            action: { type: 'string', required: true, enum: ['plan', 'copy', 'release'], description: '"plan" (writes nothing), "copy" (into the live side, with a page draft) or "release" (delete the copied originals).' },
            sources: { type: 'array', zod: z.array(z.string().min(1).max(1000)).max(50), description:'With copy or release: only these sources, each by the `from.prefix` the plan answered. None named takes every source.' },
        },
    },
    {
        name: 'aimeat_app_space_usage',
        description: `${WHAT} What the space holds (keys, files and bytes of both sides, as the quota counts them), what every app space of the owner holds together, and the operator's limits: bytes per app, keys per app, bytes per owner, the file size and the value size; for an app that belongs to an organism the shared ceiling is the organism's (\`shared_by\`). Past a limit a write that adds is refused (QUOTA_EXCEEDED), whoever writes; one that adds nothing and a delete always pass. \`deleted\` says how many deleted keys of each side the node still keeps, their bytes, the most it keeps a side (\`max_keys\`, \`max_bytes\`; past them the oldest go) and for how many days (\`kept_days\`); they take no room of the space. With \`by_part\`: the space part by part on one side (\`side\`), the keys grouped by first segment, the files by first folder and the row spaces, each with who reads it, its count, bytes and last change, and the space's last read and write and its unused mark (nobody read it in 12 months). Same as GET /v1/apps/{appId}/space/usage and GET /v1/apps/{appId}/space/overview.`,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'App Space Usage', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'memory:read',
        surfaces: ['agent', 'appdev'],
        input: {
            app_id: APP_ID,
            by_part: { type: 'boolean', description: 'true: answer the space part by part (the keys, files and row spaces with who reads each) instead of the totals.' },
            side: SIDE,
        },
    },
    {
        name: 'aimeat_app_space_rows_append',
        description: `${ROWS} Appends rows in the caller's own name (the person's, also when their agent or the app writes): \`rows\`, at most 100, each { body, row_id?, occurred_at? }. A space with onePerUser keeps one row per person and an append replaces it; with keep "higher" or "lower" the better rank stays and \`kept\` counts the rows that did not beat it. Refused: ROW_SPACE_NOT_FOUND (the map declares no such space), FORBIDDEN (the space takes rows from members or builders only), SCHEMA_VALIDATION_FAILED (a body does not meet the space's schema; nothing is written), ROW_NOT_YOURS (the row id is another person's), ROW_EXISTS (the space does not edit rows), RATE_LIMITED (rows written per person per minute, replaced and removed ones too), SPACE_FULL, ROW_TOO_LARGE, SECRET_IN_VALUE, QUOTA_EXCEEDED (the app's space is full: the row is not stored, whoever appends it, until the owner removes content or the operator gives more room). Same as POST /v1/apps/{appId}/space/rows/{space}.`,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Append App Space Rows', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'memory:write',
        surfaces: ['agent', 'appdev'],
        input: {
            app_id: APP_ID,
            space: ROW_SPACE,
            rows: {
                type: 'array', required: true, description: 'The rows: [{ "body": { ... }, "row_id"?: "...", "occurred_at"?: "ISO time" }], at most 100.',
                zod: z.array(z.object({
                    body: z.record(z.string(), z.unknown()),
                    row_id: z.string().max(200).optional(),
                    occurred_at: z.string().max(40).optional(),
                }).strict()).min(1).max(100),
            },
            side: SIDE,
        },
    },
    {
        name: 'aimeat_app_space_rows_read',
        description: `${ROWS} Reads one page of a row space, newest first, or best first with order "rank-desc" when the space ranks (a leaderboard). Each row has row_id, body, the times, \`mine\` (whether the caller wrote it) and \`rank\` when the space ranks; the author's identity only for the app's builders and the operator. \`where\` filters by the fields the space indexes; \`mine\` true reads only the caller's own rows. Pages: \`limit\` (default 100, at most 500) and \`cursor\`. Same as GET /v1/apps/{appId}/space/rows/{space}.`,
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Read App Space Rows', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'memory:read',
        surfaces: ['agent', 'appdev'],
        input: {
            app_id: APP_ID,
            space: ROW_SPACE,
            where: { type: 'object', description: 'Field and value pairs of the fields the space indexes (its indexOn), e.g. { "level": "3" }.', zod: z.record(z.string(), z.union([z.string().max(500), z.number(), z.boolean()])) },
            mine: { type: 'boolean', description: 'Only the caller\'s own rows.' },
            order: { type: 'string', enum: ['desc', 'asc', 'rank-desc', 'rank-asc'], description: '"desc" (newest first, default), "asc", or "rank-desc" / "rank-asc" by the space\'s rankBy number.' },
            since: { type: 'string', description: 'Only rows that occurred at or after this ISO time.' },
            until: { type: 'string', description: 'Only rows that occurred at or before this ISO time.' },
            changed_since: { type: 'string', description: 'Only rows changed after this ISO time.' },
            side: SIDE,
            limit: { type: 'number', description: 'At most this many in one answer (default 100, at most 500).', zod: z.number().int().min(1).max(500) },
            cursor: { type: 'string', description: 'The `cursor` of the previous page.' },
        },
    },
    {
        name: 'aimeat_app_space_rows_delete',
        description: `${ROWS} Removes one row. The person who wrote it removes it when the space allows (own "edit" or "delete", the default); the app's builders remove any row, which is how an app moderates; the operator too, written in the app's audit log. Same as DELETE /v1/apps/{appId}/space/rows/{space}/{rowId}.`,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Delete App Space Row', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'memory:write',
        surfaces: ['agent', 'appdev'],
        input: {
            app_id: APP_ID,
            space: ROW_SPACE,
            row_id: { type: 'string', required: true, description: 'The row\'s row_id, as the read answers it.' },
            side: SIDE,
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
