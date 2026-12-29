/**
 * @file tool-call-defs-app-draft-edit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description CLI-fallback definitions for the four incremental app-draft tools: write a piece,
 *   replace an exact passage, read a line range, seed the slot from a published version.
 *
 *   Their own file rather than tool-call-defs-apps.ts, which is already 716 lines and would go past
 *   the 800-line ceiling with these in it.
 *
 *   Each is a thin proxy to the REST route its MCP twin calls, which is the point: the draft edit
 *   exists once, in services/app/draft-edit.ts, and all three doors reach it the same way. Note that
 *   `content` here is PLAIN TEXT while aimeat_app_draft_save takes base64 — a caller composing HTML
 *   is not moving a file, and base64 would inflate every chunk by a third.
 * @structure appDraftEditTools — ConnectCliToolDefinition[]
 * @usage
 *   import { appDraftEditTools } from './tool-call-defs-app-draft-edit.js';
 * @version-history
 *   2026-12-29 -- aimeat_image_generate names its route's own wait (security review portion 92, I-1).
 *   2026-11-27 -- aimeat_app_draft_seed forwards `template`.
 *   2026-10-18 -- aimeat_image_generate takes `reference_images` and `mask` (Comicland v3 A-1, A-2).
 *   2026-10-18 -- aimeat_app_draft_write and aimeat_app_draft_seed forward `notice` (DRAFT_NOTICE_PARAM).
 *   2026-09-28 -- aimeat_image_generate takes `role`, the AI role the call runs as.
 *   2026-09-27 -- aimeat_app_screenshot moved into aimeat_app_manage (action "screenshot").
 *   v1.0.0 — 2026-08-16 — Initial.
 */
import type { JsonObject, ConnectCliToolDefinition } from './tool-call-helpers.js';
import { query, requiredString, optionalString, optionalNumber, optionalBoolean } from './tool-call-helpers.js';
import { AI_ROLE_PARAM } from '../tool-catalog/definitions/ai-models.js';
import { ROUTE_WAIT_MS } from '../services/ai/turn-timeout.js';

/** What the draft changes (services/app/news.ts). Forwarded as given: an empty string clears it. */
export const DRAFT_NOTICE_PARAM = {
    type: 'string',
    description: 'One sentence, at most 280 characters, on what this draft changes. The app\'s builders see it on the app page; an empty string clears it.',
} as const;

/** The notice as the route takes it, an empty string included. */
export function draftNoticeBody(input: JsonObject, body: JsonObject): void {
    if (typeof input.notice === 'string') body.notice = input.notice;
}

export const appDraftEditTools: ConnectCliToolDefinition[] = [
    {
        // → POST /v1/apps/:owner/:filename/draft/write
        name: 'aimeat_app_draft_write',
        description: 'Write a PIECE of the app draft, so a file larger than one model response can be built across calls. content is plain UTF-8 text, not base64.',
        input: {
            filename: { type: 'string', required: true, description: 'App filename this draft stages (e.g. "pong.html").' },
            owner: { type: 'string', description: 'Whose catalogue the app is in. Omit for your own; naming somebody else works only when they granted you a development right on it.' },
            content: { type: 'string', required: true, description: 'The text to write. Plain UTF-8, not base64.' },
            mode: { type: 'string', enum: ['append', 'replace'], description: 'append (default) adds to the end; replace overwrites the whole draft.' },
            expected_size_bytes: { type: 'number', description: 'Refuse unless the draft is currently this many bytes.' },
            name: { type: 'string', description: 'Display name (defaults to the live app\'s, or the draft\'s once set).' },
            description: { type: 'string', description: 'Description (defaults to the live app\'s, or the draft\'s once set).' },
            notice: DRAFT_NOTICE_PARAM,
        },
        handler: ({ client, config }, input) => {
            const filename = requiredString(input, 'filename');
            const body: JsonObject = { content: requiredString(input, 'content') };
            const mode = optionalString(input, 'mode'); if (mode) body.mode = mode;
            const expected = optionalNumber(input, 'expected_size_bytes'); if (expected !== undefined) body.expected_size_bytes = expected;
            const name = optionalString(input, 'name'); if (name) body.name = name;
            const description = optionalString(input, 'description'); if (description !== undefined) body.description = description;
            draftNoticeBody(input, body);
            return client.post(`/v1/apps/${encodeURIComponent(optionalString(input, 'owner') ?? config.owner)}/${encodeURIComponent(filename)}/draft/write`, body);
        },
    },
    {
        // → POST /v1/apps/:owner/:filename/draft/replace
        name: 'aimeat_app_draft_replace',
        description: 'Replace an exact passage inside the app draft. old_string must match exactly and be unique unless replace_all is set.',
        input: {
            filename: { type: 'string', required: true, description: 'App filename whose draft to edit.' },
            owner: { type: 'string', description: 'Whose catalogue the app is in. Omit for your own; naming somebody else works only when they granted you a development right on it.' },
            old_string: { type: 'string', required: true, description: 'The exact text to replace, including indentation.' },
            new_string: { type: 'string', required: true, description: 'What to put there instead.' },
            replace_all: { type: 'boolean', description: 'Replace every occurrence instead of requiring exactly one.' },
        },
        handler: ({ client, config }, input) => {
            const filename = requiredString(input, 'filename');
            const body: JsonObject = {
                old_string: requiredString(input, 'old_string'),
                new_string: requiredString(input, 'new_string'),
            };
            if (optionalBoolean(input, 'replace_all')) body.replace_all = true;
            return client.post(`/v1/apps/${encodeURIComponent(optionalString(input, 'owner') ?? config.owner)}/${encodeURIComponent(filename)}/draft/replace`, body);
        },
    },
    {
        // → GET /v1/apps/:owner/:filename/draft/lines
        name: 'aimeat_app_draft_read',
        description: 'Read a line range of the app draft, with the total line count and size. Bounded, so one call cannot pull a whole app into context.',
        input: {
            filename: { type: 'string', required: true, description: 'App filename whose draft to read.' },
            owner: { type: 'string', description: 'Whose catalogue the app is in. Omit for your own; naming somebody else works only when they granted you a development right on it.' },
            offset: { type: 'number', description: 'First line to return, 1-based. Default 1.' },
            limit: { type: 'number', description: 'How many lines to return. Default 400, maximum 2000.' },
        },
        handler: ({ client, config }, input) => {
            const filename = requiredString(input, 'filename');
            const qs = query({
                offset: optionalNumber(input, 'offset'),
                limit: optionalNumber(input, 'limit'),
            });
            return client.get(`/v1/apps/${encodeURIComponent(optionalString(input, 'owner') ?? config.owner)}/${encodeURIComponent(filename)}/draft/lines${qs}`);
        },
    },
    {
        // → POST /v1/apps/:owner/:filename/draft/seed
        name: 'aimeat_app_draft_seed',
        description: 'Copy a published app into the draft slot, server-side, so an app that is already live can be continued.',
        input: {
            filename: { type: 'string', required: true, description: 'The draft slot to write into.' },
            owner: { type: 'string', description: 'Whose catalogue the app is in. Omit for your own; naming somebody else works only when they granted you a development right on it.' },
            from_filename: { type: 'string', description: 'The published app to copy from. Defaults to filename.' },
            version: { type: 'number', description: 'Which published version. Defaults to the newest.' },
            template: { type: 'string', description: 'In place of from_filename and version: the id of a genre or a shell this node ships, whose page is copied into the draft slot.' },
            notice: DRAFT_NOTICE_PARAM,
        },
        handler: ({ client, config }, input) => {
            const filename = requiredString(input, 'filename');
            const body: JsonObject = {};
            const from = optionalString(input, 'from_filename'); if (from) body.from_filename = from;
            const version = optionalNumber(input, 'version'); if (version !== undefined) body.version = version;
            const template = optionalString(input, 'template'); if (template) body.template = template;
            draftNoticeBody(input, body);
            return client.post(`/v1/apps/${encodeURIComponent(optionalString(input, 'owner') ?? config.owner)}/${encodeURIComponent(filename)}/draft/seed`, body);
        },
    },
    {
        // → POST /v1/ai/image
        name: 'aimeat_image_generate',
        waitMs: ROUTE_WAIT_MS['/v1/ai/image'],
        description: 'Make a picture from a description on the owner AI key and store it. Returns a storage key and a URL, not the image.',
        input: {
            prompt: { type: 'string', required: true, description: 'What the picture should show.' },
            size: { type: 'string', description: 'Provider-specific size, e.g. "1024x1024".' },
            storage_key: { type: 'string', description: 'Where to store it.' },
            public: { type: 'boolean', description: 'Make it publicly readable so a model or page can fetch it.' },
            model: { type: 'string', description: 'Override the image model.' },
            app_id: { type: 'string', description: 'Attribution for the per-app quota and the spend report.' },
            provider: { type: 'string', description: 'One of the owner\'s AI providers, or a type. No fallback then.' },
            fallback: { type: 'boolean', description: 'false keeps the call on its first provider.' },
            role: { type: 'string', description: AI_ROLE_PARAM },
            reference_images: { type: 'array', description: 'Up to 16 pictures the model works from, each { storage_key } or { data_url }.' },
            mask: { type: 'object', description: 'A PNG whose transparent pixels mark the area of the first reference to redraw.' },
        },
        handler: ({ client }, input) => {
            const body: JsonObject = { prompt: requiredString(input, 'prompt') };
            // Passed as given: the route reads and checks every picture (services/ai-inputs/call-files.ts).
            if (Array.isArray(input.reference_images)) body.reference_images = input.reference_images;
            if (input.mask && typeof input.mask === 'object') body.mask = input.mask;
            const size = optionalString(input, 'size'); if (size) body.size = size;
            const key = optionalString(input, 'storage_key'); if (key) body.storage_key = key;
            if (optionalBoolean(input, 'public')) body.public = true;
            const model = optionalString(input, 'model'); if (model) body.model = model;
            const appId = optionalString(input, 'app_id'); if (appId) body.app_id = appId;
            const provider = optionalString(input, 'provider'); if (provider) body.provider = provider;
            const fallback = optionalBoolean(input, 'fallback'); if (fallback !== undefined) body.fallback = fallback;
            const role = optionalString(input, 'role'); if (role) body.role = role;
            return client.post('/v1/ai/image', body);
        },
    },
];
