/**
 * @file src/tool-catalog/member-node.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tools a person's home node forwards to another node where the person has a member
 *   account (federation phase 3, decisions V3 and V4 of 2026-12-13), and the `node` field they take.
 *
 *   A person connects their AI to their home node only. A call to one of these tools that names an
 *   organism, a workspace or an app on another node is sent there, signed by the home node, and the
 *   other node runs the same tool for the person's member account (services/federation/member-act/).
 *   The AI uses the same tools as before; `node` names the other node when the AI knows it (from
 *   aimeat_discover or an earlier answer), and an organism the home node has on the person's
 *   membership map finds its node without it.
 *
 *   WHICH TOOLS. Reading, writing and searching organisms, workspaces and apps, and an organism's
 *   members, plus aimeat_discover (V4); since phase A.1 also finding and calling a capability or an
 *   AI function, and reading, accepting and ending an EXCHANGE offering's contract for the member
 *   account. Never an account, agent, wallet or operator tool: those
 *   belong to the home node. Making, archiving, moving or deleting an organism, a workspace or an app
 *   is not forwarded either; the person does that on the node itself.
 *
 *   The field is added to each tool's catalog entry here, in one place (tool-catalog/definitions.ts),
 *   so the node MCP, the connector MCP and the CLI dispatch all take it, and `check:mcp-schemas`
 *   holds the three to one schema.
 * @structure MEMBER_NODE_TOOLS · HOME_ACCOUNT_TOOLS · NODE_FIELD · HOME_NODE_FIELD · isMemberNodeTool() · isForwardedTool() · withMemberNodeField()
 * @usage const def = withMemberNodeField(definition);
 * @version-history
 *   2026-12-24 — HOME_ACCOUNT_TOOLS: a person's notes and messages at the AIMEAT their home computer joined.
 *   v1.6.0 — 2026-12-24 — aimeat_reuse is forwarded and takes no `node`: the call is answered at home, which
 *     asks the other nodes itself and keeps the receipt (ASKED_FROM_HOME).
 *   v1.5.0 — 2026-12-16 — aimeat_own_node is forwarded: a person asks the hub for an own node's code as their member account (federation phase C.1).
 *   v1.4.0 — 2026-12-16 — The message and group tools are forwarded: the member account writes in its groups there (federation phase B.3).
 *   v1.3.0 — 2026-12-16 — The board tools are forwarded: the member account reads, posts and subscribes (federation phase B.1).
 *   v1.2.0 — 2026-12-16 — aimeat_datapackage_export is forwarded: a package shared with the person reads as their member account (federation phase A.5).
 *   v1.1.0 — 2026-12-16 — Capabilities (AI functions among them) and EXCHANGE offerings and contracts are forwarded (federation phase A.1).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3, decisions V3 and V4).
 */
import { z } from 'zod';
import type { AimeatToolDefinition, ToolInputField } from './definitions/types.js';

/** The tools a home node forwards to a member-account node (decision V4). */
export const MEMBER_NODE_TOOLS: ReadonlySet<string> = new Set([
  'aimeat_discover',
  // Organisms: read, search, the members, and the person's own joining and leaving.
  'aimeat_organism_list', 'aimeat_organism_get', 'aimeat_organism_overview', 'aimeat_organism_members',
  'aimeat_organism_search', 'aimeat_organism_apps', 'aimeat_organism_invitations',
  'aimeat_organism_invitation_respond', 'aimeat_organism_join', 'aimeat_organism_leave',
  // Workspaces: read, write, search, comment.
  'aimeat_workspace_list', 'aimeat_workspace_overview', 'aimeat_workspace_read', 'aimeat_workspace_write',
  'aimeat_workspace_publish', 'aimeat_workspace_revert_to_draft', 'aimeat_workspace_doc_append',
  'aimeat_workspace_doc_section_replace', 'aimeat_workspace_sections_set', 'aimeat_workspace_rows_read',
  'aimeat_workspace_rows_append', 'aimeat_workspace_rows_stats', 'aimeat_workspace_comment',
  'aimeat_workspace_comments', 'aimeat_workspace_suggestions', 'aimeat_workspace_members',
  // Apps: read an app, call its tools, read and write its space.
  'aimeat_app_list', 'aimeat_app_get', 'aimeat_app_tools_get', 'aimeat_app_tool_invoke',
  'aimeat_app_space_read', 'aimeat_app_space_rows_read', 'aimeat_app_space_write', 'aimeat_app_space_rows_append',
  'aimeat_app_feedback_send', 'aimeat_app_feedback_list',
  // Capabilities, AI functions among them: find one and call it (federation phase A.1).
  'aimeat_capabilities_list', 'aimeat_capabilities_get', 'aimeat_capabilities_invoke',
  // EXCHANGE: read the offerings, accept one for the member account, read and end its contracts (phase A.1).
  'aimeat_exchange_offerings', 'aimeat_exchange_offering_get', 'aimeat_exchange_accept',
  'aimeat_exchange_contracts', 'aimeat_exchange_contract_off',
  // A data package shared with the person: its rows, read as the member account (phase A.5).
  'aimeat_datapackage_export',
  // Material: what that node holds, and one item taken into use there (services/reuse/).
  'aimeat_reuse',
  // Boards: read, post, reply, react and subscribe as the member account (federation phase B.1).
  'aimeat_board_list', 'aimeat_board_read', 'aimeat_board_members', 'aimeat_board_post', 'aimeat_board_reply',
  'aimeat_board_react', 'aimeat_board_subscribe',
  // Messages and group conversations of the member account: send, read a thread, react, and answer,
  // read or leave a group (federation phase B.3).
  'aimeat_dm_send', 'aimeat_dm_thread', 'aimeat_dm_inbox', 'aimeat_dm_react', 'aimeat_dm_group_get',
  'aimeat_dm_group_members', 'aimeat_dm_group_invitations', 'aimeat_dm_group_answer', 'aimeat_dm_group_leave',
  // A person's own nodes in the hub's networks, as the member account there (federation phase C.1).
  'aimeat_own_node',
]);

/**
 * The tools beside those that reach the person's own account at the AIMEAT their home computer joined
 * (services/home-link/account-rights.ts): their notes and their own messages. A member account has
 * neither of its person's, so these are forwarded nowhere else.
 */
export const HOME_ACCOUNT_TOOLS: ReadonlySet<string> = new Set([
  'aimeat_memory_read', 'aimeat_memory_list',
  'aimeat_dm_inbox_as_owner', 'aimeat_dm_thread_as_owner', 'aimeat_dm_send_as_owner',
]);

/** Forwarded tools the home node calls itself: an item's own id names its node, so they take no `node`. */
const ASKED_FROM_HOME: ReadonlySet<string> = new Set(['aimeat_reuse']);

/** A node id as nodes name themselves: lowercase letters, digits and hyphens. */
export const NODE_ID_SCHEMA = z.string().min(3).max(128).regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);

/** The `node` field each forwarded tool takes. */
export const NODE_FIELD: ToolInputField = {
  type: 'string',
  zod: NODE_ID_SCHEMA,
  description: 'Another AIMEAT server where the person has a member account, as its node id (aimeat_discover names it on every result from there). '
    + 'Leave it out for this server. An organism on another server is found without it once the person is a member there.',
};

/** The `node` field of a HOME_ACCOUNT_TOOLS tool. */
export const HOME_NODE_FIELD: ToolInputField = {
  type: 'string',
  zod: NODE_ID_SCHEMA,
  description: 'On a home computer whose person connected their account here to their account at an AIMEAT on the internet: that AIMEAT\'s node id, to use the person\'s own notes or messages there. Leave it out for this server.',
};

/** May a call of this tool be sent to another node at all? Where to is decided by services/federation/member-act/forward.ts. */
export function isForwardedTool(name: string): boolean {
  return MEMBER_NODE_TOOLS.has(name) || HOME_ACCOUNT_TOOLS.has(name);
}

export function isMemberNodeTool(name: string): boolean {
  return MEMBER_NODE_TOOLS.has(name);
}

/** The definition with `node` among its inputs when a caller names the node; otherwise unchanged. */
export function withMemberNodeField(def: AimeatToolDefinition): AimeatToolDefinition {
  if (!isForwardedTool(def.name) || def.input.node) return def;
  return { ...def, input: { ...def.input, node: HOME_ACCOUNT_TOOLS.has(def.name) ? HOME_NODE_FIELD : NODE_FIELD } };
  if (!MEMBER_NODE_TOOLS.has(def.name) || ASKED_FROM_HOME.has(def.name) || def.input.node) return def;
  return { ...def, input: { ...def.input, node: NODE_FIELD } };
}
