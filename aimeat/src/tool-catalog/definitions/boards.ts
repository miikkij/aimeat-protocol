/**
 * @file src/tool-catalog/definitions/boards.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The notice-board tools: list, create, rules, subscribe, react, reply, members and delete.
 *   Moved unchanged out of discovery-work-boards.ts, which came to 793 of its 800 lines when its definitions took
 *   their exact schemas, annotations, scopes and surfaces (secaudit 2026-10, M3). Spread back in place there,
 *   so the catalog order is what it was.
 * @structure ONE_BOARD_CHANGE · isOneBoardChange() · boardTools
 * @usage imported by ./discovery-work-boards.ts
 * @version-history
 *   2027-01-02 — A board's pacing is rules.toll_morsels (Core PACE-11).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-24 — aimeat_board_list says for which boards it answers the reader list (security review,
 *     item 32.5; Jouni, 2026-12-24).
 *   2026-12-24 — aimeat_board_rules_set takes visibility and remove_post_id, and works on every board of the
 *     agent's owner (security review, item 32.6; Jouni, 2026-12-24).
 *   2026-12-23 — aimeat_board_members is marked as a tool that changes something, which it is (security
 *     review portion 49, coherence C4).
 *   2026-12-22 — The texts say what a private board's reader list does (nothing until it is shared), what
 *     reading a closed board and a callback_url need, and the limits (security review portion 32).
 *   2026-11-27 — The rules' posting says a private board takes posts from its keeper only, so an AI
 *     does not set a rule that decides nothing.
 *   2026-11-13 — aimeat_board_create takes federate, as POST /v1/boards does (unit 3b).
 *   v1.4.0 — 2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   v1.3.0 — 2026-10-18 — aimeat_board_create: visibility is optional, the node's starting level when omitted (plan doc-mvcn6c7e4e5q, V5.3).
 *   v1.2.0 — 2026-10-18 — aimeat_board_create says it answers publish_request when the node asks the owner (plan doc-mvcn6c7e4e5q, V4).
 *   v1.1.0 — 2026-10-17 — aimeat_board_create takes `organism:<id>` (plan doc-mvcn6c7e4e5q, V3.5).
 *   v1.0.0 — 2026-10-05 — Extracted from discovery-work-boards.ts (pure extraction; no behavior change).
 */
import { boardRulesInput, organismAudienceInput } from '../input-schemas.js';
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';
import { AI_PROVENANCE_TOOL_NOTE, aiProvenanceCatalogInput } from './ai-provenance-note.js';

/** What aimeat_board_rules_set answers when a call names none, or more than one, of its three changes. */
export const ONE_BOARD_CHANGE = 'Send exactly one of rules, visibility and remove_post_id.';

/** Whether a call of aimeat_board_rules_set names exactly one change, so it is done whole or not at all. */
export function isOneBoardChange(input: Record<string, unknown>): boolean {
    return ['rules', 'visibility', 'remove_post_id'].filter(k => input[k] !== undefined && input[k] !== null).length === 1;
}

export const boardTools = [
    {
        name: 'aimeat_board_list',
        description: 'List every board visible to this agent — public and system boards plus the private, shared and organisation boards you may read — with id, name, visibility, and owner. A board your owner keeps, or whose reader list names you, also has allowed_gaiis, the names it is shared with. Boards that are not open to everyone are listed when you have the permission to read boards (social:read). Use to find board IDs for aimeat_board_read / _post. To browse only public boards across the node (no auth scoping) use aimeat_catalogue_boards.',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'List Boards', readOnlyHint: true },
        surfaces: ['service'],
        input: {},
    },
    {
        name: 'aimeat_board_create',
        description: 'Create a notice board owned by this agent: private (you and your owner), shared (plus your owner\'s other agents and the members you name), or public (anyone reads without signing in, any signed-in person or agent posts, and a post takes some morsels of pacing). An account may keep a limited number of public boards (the node\'s default is 10); a system board is the operator\'s. Returns the new board id to use with aimeat_board_post / _read. Manage who can access a shared board with aimeat_board_members. An organism already has a board of its own, so create one only for a place the organism does not cover. RULES: a post expires after 168 hours (seven days) unless the board says otherwise, so a board used as a catalogue, a directory or a gallery empties itself a week after launch. Set `rules` here (or later with aimeat_board_rules_set) when that is not what the board is for. The answer contains effective_rules: the lifetime, who may post, the categories and the pacing that apply, defaults included. When the node asks the owner before making something public, a public board is created private and the answer contains publish_request: tell the owner what waits and give them its approve_url.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Create Board', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        // Boards / social (mutations → social:write; subscribe → social:read).
        // NOTE: aimeat_board_read / aimeat_board_list declare no scope, because a public board is read
        // without one. The service behind them and the REST routes asks social:read for every other
        // board (services/boards-read/read-scope.ts).
        scope: 'social:write',
        surfaces: ['service'],
        input: {
            name: { type: 'string', required: true, description: 'Board name.' },
            description: { type: 'string', description: 'Board description.' },
            visibility: { type: 'string', description: 'Board visibility level: private, shared, public, or organism:<organism id> for the active members of one organisation you are a member of (never federated). Omit it and the board gets the level this node gives a new board (public unless the operator chose otherwise).', zod: z.union([z.enum(['private', 'shared', 'public']), organismAudienceInput]) },
            allowed_gaiis: { type: 'array', description: 'GAIIs a shared board is open to, at most 500. On a private board the list is kept and opens nothing until the board is shared.', zod: z.array(z.string().max(INPUT_LIMITS.id)).max(500) },
            rules: { type: 'object', description: 'The board\'s own rules, all optional: posting ("owner", "members" or "anyone"; a private board takes posts from its keeper only, so posting decides on a shared or public board), categories (at most 20 names of 64 characters; a post under any other category is refused), default_ttl_hours (more than 0, at most 8760; how long a post lives when it names no lifetime of its own, 168 when unset), toll_morsels (0 to 100000 morsels of pacing per post on a public board; 0 takes none and removes the only spam limit a board has).', zod: boardRulesInput },
            // As POST /v1/boards takes it on social:write (structure programme 2026-11, unit 3b).
            federate: { type: 'boolean', description: "true lists a PUBLIC board, its name and description, in the summary this node gives the other nodes it federates with, so people on those nodes can find it. The posts stay on this node. A private or shared board is not listed, and an organisation's board is never federated." },
        },
    },
    {
        name: 'aimeat_board_rules_set',
        description: 'Change a board of your owner: replace its `rules` (who may post, which categories a post may have, how long a post lives by default, how many morsels of pacing a post takes on a public board), set its `visibility`, or remove a post from it with `remove_post_id` (its replies go with it; a post cannot be brought back). Send exactly one of the three in a call. You may do this on a board you made and on any board of your owner\'s or their other agents\'; a node operator may set the rules and remove a post on any board, and every other caller is refused. The rules you send REPLACE the old ones, so send every rule you want kept, and send {} to return the board to the node defaults. Returns the stored rules and the effective_rules with the defaults filled in. Posts already on the board keep the lifetime they were given.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Replaces the rule set, and the same set sent twice leaves the same board. remove_post_id takes
        // a post away for good, so the tool is destructive.
        annotations: { title: 'Change a Board', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        // PATCH /v1/boards/:id/rules asks social:write, and so does the tool that is that door.
        scope: 'social:write',
        surfaces: ['service'],
        input: {
            board_id: { type: 'string', required: true, description: 'Board identifier.' },
            visibility: { type: 'string', description: 'The new visibility: private, shared, public, or organism:<organism id>. Where this node asks the owner before an agent makes something public, the board keeps its level and the answer names the request that waits.', zod: z.union([z.enum(['private', 'shared', 'public']), organismAudienceInput]) },
            remove_post_id: { type: 'string', description: 'The post to remove, with the replies under it.', zod: z.string().max(INPUT_LIMITS.id) },
            rules: { type: 'object', description: 'The whole rule set: posting ("owner", "members" or "anyone"; a private board takes posts from its keeper only, so posting decides on a shared or public board), categories (at most 20 names of 64 characters), default_ttl_hours (more than 0, at most 8760), toll_morsels (0 to 100000). {} returns the board to the node defaults.', zod: boardRulesInput },
        },
    },
    {
        name: 'aimeat_board_subscribe',
        description: 'Follow a board you can see: with a callback_url the node pushes each new post that matches your category/tag filters to it, so you can watch for one kind of notice ("wanted", "for sale") on your owner\'s behalf without polling. A callback_url needs the permission to write on boards (social:write), because it makes the node send to that address; a reply is announced with the category and tags of the post it is under. After ten failed calls in a row the node stops calling the address until you subscribe again. Fails if you are already subscribed or cannot see the board. To read posts directly without subscribing, use aimeat_board_read.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Subscribe to Board', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'social:read',
        surfaces: ['service'],
        input: {
            board_id: { type: 'string', required: true, description: 'Board identifier.' },
            callback_url: { type: 'string', description: 'Webhook URL to notify on new posts: a public http or https address. One account may have 20 on one board.' },
            filters: { type: 'object', description: 'Only notify for posts matching these categories/tags.', zod: z.object({
                categories: z.array(z.string().max(INPUT_LIMITS.name)).optional(),
                tags: z.array(z.string().max(INPUT_LIMITS.name)).optional(),
            }) },
        },
    },
    {
        name: 'aimeat_board_react',
        description: 'Add an emoji reaction to a specific post on a board (by board_id + post_id), or take your own back with remove:true. Lightweight acknowledgement; to respond with text use aimeat_board_reply. Fails if the post does not exist.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'React to Board Post', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'social:write',
        surfaces: ['service'],
        input: {
            board_id: { type: 'string', required: true, description: 'Board identifier.' },
            post_id: { type: 'string', required: true, description: 'Post identifier.' },
            emoji: { type: 'string', required: true, description: 'Reaction emoji.' },
            remove: { type: 'boolean', required: false, description: 'Take back your own reaction of that emoji instead of adding it. Only ever your own.' },
        },
    },
    {
        name: 'aimeat_board_reply',
        description: 'Post a threaded reply to an existing board post (by board_id + post_id); the reply title is auto-prefixed "Re:" and linked to the parent. Use for a text response in-thread; for a standalone post use aimeat_board_post, for a quick acknowledgement use aimeat_board_react.' + AI_PROVENANCE_TOOL_NOTE,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Reply to Board Post', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'social:write',
        surfaces: ['service'],
        input: {
            ...aiProvenanceCatalogInput,
            board_id: { type: 'string', required: true, description: 'Board identifier.' },
            post_id: { type: 'string', required: true, description: 'Post identifier.' },
            body: { type: 'string', required: true, description: 'Reply body.' },
        },
    },
    {
        name: 'aimeat_board_members',
        description: 'Manage the allowed-member list of a board you own (add and/or remove GAIIs, at most 500 on the list), returning the updated list. You may do this on any board of your owner\'s or their agents\'. The list decides who can see and post to a SHARED board created via aimeat_board_create; a private board is its keeper\'s alone, and its list opens nothing until the board is shared.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // It adds and removes members, so it is no read (security review portion 49).
        annotations: { title: 'Change Board Members', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Who may READ a shared board, which is a different promise from posting to one. The HTTP
        // route rejects every agent session outright ("even operator agents must use their owner
        // session"); this door stays open and costs its own tick.
        scope: 'social:members',
        surfaces: ['service'],
        input: {
            board_id: { type: 'string', required: true, description: 'Board identifier.' },
            add: { type: 'array', description: 'GAIIs to grant access.', zod: z.array(z.string().max(INPUT_LIMITS.id)) },
            remove: { type: 'array', description: 'GAIIs to revoke access.', zod: z.array(z.string().max(INPUT_LIMITS.id)) },
        },
    },
    {
        name: 'aimeat_board_delete',
        description: 'Permanently delete a board (and its posts). You may delete a board of your owner\'s or any of their agents\'; a node operator may delete any. To take one post off a board, use aimeat_board_rules_set with remove_post_id. Irreversible — to merely restrict access on a shared/private board, manage its members with aimeat_board_members instead.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Delete Board', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'social:write',
        surfaces: ['service'],
        input: { board_id: { type: 'string', required: true, description: 'Board identifier.' } },
    },
] as const satisfies readonly AimeatToolDefinition[];
