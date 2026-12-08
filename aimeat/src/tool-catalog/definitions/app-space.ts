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

export const appSpaceTools = [
    {
        name: 'aimeat_app_space_list',
        description: `${WHAT} Lists one page of the space's keys (\`kind\` "keys", under \`prefix\`) or files (\`kind\` "files", under \`folder\`), with each one's size and audience and never a value. Pages: \`limit\` (default 100, at most 500) and \`cursor\` from \`next_cursor\`. Same as GET /v1/apps/{appId}/space/keys and /files.`,
        caller: 'agent',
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
        caller: 'agent',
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
        caller: 'agent',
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
        caller: 'agent',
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
        description: `${WHAT} Deletes one key (\`key\`) or one file (\`path\`) from one side. Same as DELETE /v1/apps/{appId}/space/keys/{key} and /files/{path}.`,
        caller: 'agent',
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
        description: `${WHAT} Copies the draft side to the live side: the keys under \`prefix\`, the files under \`folder\`, or everything (\`only\` "keys" or "files" narrows it). It overwrites and adds and never deletes. The owner, the owner's agents and a collaborator at the publisher or full level promote; a drafter is refused DRAFT_ONLY. The answer counts \`keys\` and \`files\` copied; \`more\` true means call again with the same scope; \`stopped\` names the item a refusal stopped at. Written in the app's audit log. Same as POST /v1/apps/{appId}/space/promote.`,
        caller: 'agent',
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
        name: 'aimeat_app_space_usage',
        description: `${WHAT} What the space holds (keys, files and bytes of both sides, as the quota counts them), what every app space of the owner holds together, and the operator's limits: bytes per app, keys per app, bytes per owner, the file size and the value size. Past a byte limit the app's owner pays the excess in morsels; the key limit is a wall. Same as GET /v1/apps/{appId}/space/usage.`,
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'App Space Usage', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'memory:read',
        surfaces: ['agent', 'appdev'],
        input: { app_id: APP_ID },
    },
] as const satisfies readonly AimeatToolDefinition[];
