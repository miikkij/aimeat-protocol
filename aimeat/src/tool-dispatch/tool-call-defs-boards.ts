/**
 * @file src/tool-dispatch/tool-call-defs-boards.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The board connect-call tool definitions: read, post, list, create, subscribe, react,
 *   reply, members and delete. Pure extraction from tool-call-defs-core.ts, which crossed the
 *   800-line ceiling; the handlers are unchanged from the day they moved.
 * @structure boardTools[] -- the shell handler table, registered by tool-call.ts
 * @usage import { boardTools } from './tool-call-defs-boards.js';
 * @version-history
 *   2027-01-02 -- aimeat_board_post forwards max_toll_morsels, and max_cost for one release (Core PACE-11).
 *   2026-12-24 -- aimeat_board_rules_set forwards visibility and remove_post_id to their routes (security
 *     review, item 32.6).
 *   2026-12-22 -- aimeat_board_read writes its two paths out, so check:field-reach reads its routes.
 *   2026-12-22 -- aimeat_board_read forwards post_id and cursor, aimeat_board_post max_cost (security
 *     review portion 32, F-ea477821ed, F-b74aa5bba3).
 *   2026-11-13 -- aimeat_board_post forwards ttl_hours (unit 3b).
 *   2026-11-13 -- aimeat_board_create forwards federate (unit 3b).
 *   v1.2.0 -- 2026-10-08 -- aimeat_board_post and aimeat_board_reply send ai_provenance and
 *     ai_provenance_id to their routes, which record both now (aiprov D5).
 *   v1.1.0 -- 2026-09-13 -- aimeat_board_create forwards `rules`, and aimeat_board_rules_set joins the
 *     table. The catalog now publishes both, and a parameter published there and not handled here is
 *     refused by withDeclaredInputOnly, so the two land together.
 *   v1.0.0 -- 2026-09-06 -- Extracted from tool-call-defs-core.ts (max-file-lines). The two entries
 *     that had been sitting apart from the rest (board_read, board_post) join them here.
 */
import type { JsonObject, ConnectCliToolDefinition } from './tool-call-helpers.js';
import { inputError, query, requiredString, optionalString, optionalNumber, optionalBoolean, optionalArray, optionalRecord, requiredRecord, withProvenanceFields } from './tool-call-helpers.js';
import { isOneBoardChange, ONE_BOARD_CHANGE } from '../tool-catalog/definitions/boards.js';

export const boardTools: ConnectCliToolDefinition[] = [
    {
        name: 'aimeat_board_read',
        handler: ({ client }, input) => {
            const boardId = encodeURIComponent(requiredString(input, 'board_id'));
            const postId = optionalString(input, 'post_id');
            const page = { cursor: optionalString(input, 'cursor'), limit: optionalNumber(input, 'limit') };
            // Both paths stand whole in their calls: check:field-reach skips a tool whose route it cannot read.
            return postId
                ? client.get(`/v1/boards/${boardId}/posts/${encodeURIComponent(postId)}/replies${query(page)}`)
                : client.get(`/v1/boards/${boardId}/posts${query({ category: optionalString(input, 'category'), ...page })}`);
        },
    },
    {
        name: 'aimeat_board_post',
        handler: ({ client }, input) => {
            const body: JsonObject = { title: requiredString(input, 'title'), body: requiredString(input, 'body') };
            const category = optionalString(input, 'category');
            if (category) body.category = category;
            const ttlHours = optionalNumber(input, 'ttl_hours'); if (ttlHours !== undefined) body.ttl_hours = ttlHours;
            const maxToll = optionalNumber(input, 'max_toll_morsels'); if (maxToll !== undefined) body.max_toll_morsels = maxToll;
            const maxCost = optionalNumber(input, 'max_cost'); if (maxCost !== undefined) body.max_cost = maxCost;
            return client.post(`/v1/boards/${encodeURIComponent(requiredString(input, 'board_id'))}/posts`, withProvenanceFields(body, input));
        },
    },
    {
        name: 'aimeat_board_list',
        handler: ({ client }) => client.get('/v1/boards'),
    },
    {
        name: 'aimeat_board_create',
        handler: ({ client }, input) => {
            const body: JsonObject = { name: requiredString(input, 'name') };
            const description = optionalString(input, 'description');
            const visibility = optionalString(input, 'visibility');
            const allowedGaiis = optionalArray(input, 'allowed_gaiis');
            if (description) body.description = description;
            if (visibility) body.visibility = visibility;
            // Without this a shared or private board is created with nobody on it, which reads as
            // "the board is broken" rather than "the guest list never left your machine".
            if (allowedGaiis) body.allowed_gaiis = allowedGaiis;
            // The board's own rules. Left out, the board runs on the defaults, and its posts are
            // removed seven days after they are written.
            const rules = optionalRecord(input, 'rules');
            if (rules) body.rules = rules;
            const federate = optionalBoolean(input, 'federate'); if (federate !== undefined) body.federate = federate;
            return client.post('/v1/boards', body);
        },
    },
    {
        // → PATCH /v1/boards/:id/rules, PATCH /v1/boards/:id/visibility or DELETE
        // /v1/boards/:id/posts/:postId, one per call. The routes decide who may; this only forwards.
        name: 'aimeat_board_rules_set',
        handler: ({ client }, input) => {
            const board = `/v1/boards/${encodeURIComponent(requiredString(input, 'board_id'))}`;
            if (!isOneBoardChange(input)) throw inputError(ONE_BOARD_CHANGE);
            const postId = optionalString(input, 'remove_post_id');
            if (postId) return client.delete(`${board}/posts/${encodeURIComponent(postId)}`);
            const visibility = optionalString(input, 'visibility');
            if (visibility) return client.patch(`${board}/visibility`, { visibility });
            return client.patch(`${board}/rules`, { rules: requiredRecord(input, 'rules') });
        },
    },
    {
        name: 'aimeat_board_subscribe',
        handler: ({ client }, input) => {
            const body: JsonObject = {};
            const callbackUrl = optionalString(input, 'callback_url');
            const filters = optionalRecord(input, 'filters');
            if (callbackUrl) body.callback_url = callbackUrl;
            if (filters) body.filters = filters;
            return client.post(`/v1/boards/${encodeURIComponent(requiredString(input, 'board_id'))}/subscribe`, body);
        },
    },
    {
        name: 'aimeat_board_react',
        handler: ({ client }, input) => {
            // `reaction` is the body key BoardReactionSchema names; this table sent `emoji`, so a
            // fleet agent's reaction failed validation on the way in. The same key, the same word,
            // on all three surfaces now — and `remove` withdraws the caller's own mark.
            const path = `/v1/boards/${encodeURIComponent(requiredString(input, 'board_id'))}/posts/${encodeURIComponent(requiredString(input, 'post_id'))}/react`;
            const emoji = requiredString(input, 'emoji');
            return input.remove === true
                ? client.delete(`${path}?reaction=${encodeURIComponent(emoji)}`)
                : client.post(path, { reaction: emoji });
        },
    },
    {
        name: 'aimeat_board_reply',
        handler: ({ client }, input) => client.post(
            `/v1/boards/${encodeURIComponent(requiredString(input, 'board_id'))}/posts/${encodeURIComponent(requiredString(input, 'post_id'))}/replies`,
            withProvenanceFields({ body: requiredString(input, 'body') }, input),
        ),
    },
    {
        name: 'aimeat_board_members',
        // PATCH takes `add`/`remove` lists, which is what the catalog and the connector-MCP door
        // publish. `members` was a name nothing declared, so the tool never left the dispatch.
        handler: ({ client }, input) => {
            const body: JsonObject = {};
            const add = optionalArray(input, 'add'); if (add) body.add = add;
            const remove = optionalArray(input, 'remove'); if (remove) body.remove = remove;
            return client.patch(`/v1/boards/${encodeURIComponent(requiredString(input, 'board_id'))}/members`, body);
        },
    },
    {
        name: 'aimeat_board_delete',
        handler: ({ client }, input) => client.delete(`/v1/boards/${encodeURIComponent(requiredString(input, 'board_id'))}`),
    },
];
