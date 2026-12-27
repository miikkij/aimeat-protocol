/**
 * @file src/services/home-link-record/account-rights.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a home computer may do in the account of the person who joined it, when the person
 *   has connected their home account to it.
 *
 *   FOUR RIGHTS. Reading the shared spaces and apps comes with the permission. Writing in them, reading
 *   the person's own notes, and their messages are the person's own choices. A tool that is under none
 *   of the four is refused, whatever the rights are: paying, contracts, agents, account settings,
 *   deletion and administration have no tool here.
 *
 *   The rights bound the call twice: by the tool (rightOf) and by the permission words of the token it
 *   runs with (wordsOf), which are also cut to what the agent may do at home.
 * @structure HomeAccountRights · DEFAULT_RIGHTS · rightOf(tool) · homeAccountWords(rights, held) ·
 *   wordsOfCall(tool, rights, words) · homeAccountInput(tool, input)
 * @usage const right = rightOf(body.tool); if (right === null) refuse;
 * @version-history
 *   2026-12-24 — aimeat_reuse: a search is reading, and taking material writes.
 *   v1.0.0 — 2026-12-24 — Initial (a home account connected to the person's account on the internet).
 */
import { intersectScopes } from '../../auth/effective-scopes.js';
import { READ_AS_OWNER_SCOPE } from '../../utils/scope-coverage.js';
import { OPERATOR_WORDS } from '../permission-ask.js';

/** What the person chooses. Reading the shared spaces and apps is always part of it. */
export interface HomeAccountRights { write: boolean; notes: boolean; messages: boolean }
export type HomeAccountRight = 'read' | keyof HomeAccountRights;

/** What the approval page has ticked when it opens (public/home-account.html). */
export const DEFAULT_RIGHTS: HomeAccountRights = { write: true, notes: true, messages: true };

const TOOLS: Record<HomeAccountRight, readonly string[]> = {
  read: [
    'aimeat_discover',
    'aimeat_organism_list', 'aimeat_organism_get', 'aimeat_organism_overview', 'aimeat_organism_members',
    'aimeat_organism_search', 'aimeat_organism_apps', 'aimeat_organism_invitations',
    'aimeat_workspace_list', 'aimeat_workspace_overview', 'aimeat_workspace_read', 'aimeat_workspace_rows_read',
    'aimeat_workspace_rows_stats', 'aimeat_workspace_comments',
    'aimeat_app_list', 'aimeat_app_get', 'aimeat_app_tools_get', 'aimeat_app_space_read', 'aimeat_app_space_rows_read',
    'aimeat_capabilities_list', 'aimeat_capabilities_get',
    'aimeat_board_list', 'aimeat_board_read',
  ],
  write: [
    'aimeat_workspace_write', 'aimeat_workspace_publish', 'aimeat_workspace_revert_to_draft', 'aimeat_workspace_doc_append',
    'aimeat_workspace_doc_section_replace', 'aimeat_workspace_sections_set', 'aimeat_workspace_rows_append',
    'aimeat_workspace_comment', 'aimeat_workspace_suggestions',
    'aimeat_app_tool_invoke', 'aimeat_app_space_write', 'aimeat_app_space_rows_append',
    'aimeat_app_feedback_send', 'aimeat_app_feedback_list',
    'aimeat_board_post', 'aimeat_board_reply', 'aimeat_board_react', 'aimeat_board_subscribe',
  ],
  notes: ['aimeat_memory_read', 'aimeat_memory_list'],
  messages: [
    'aimeat_dm_inbox_as_owner', 'aimeat_dm_thread_as_owner', 'aimeat_dm_send_as_owner',
    'aimeat_dm_send', 'aimeat_dm_inbox', 'aimeat_dm_thread', 'aimeat_dm_react',
  ],
};

/** The permission words the tools of each right need. */
const WORDS: Record<HomeAccountRight, readonly string[]> = {
  // memory:read is what an app's space is read with; wordsOfCall() keeps it from opening the notes.
  read: ['organism:read', 'memory:read'],
  write: ['organism:write', 'social:write', 'social:read', 'memory:write', 'app:write', 'exchange:invoke', 'ext:invoke'],
  notes: ['memory:read', READ_AS_OWNER_SCOPE],
  messages: ['messages:read', 'messages:send', 'messages:read-as-owner', 'messages:send-as-owner'],
};

const REUSE_READS: ReadonlySet<string> = new Set(['find', 'look', 'uses', 'watches']);

/** The right a call is under, or null when a home computer never makes it. */
export function rightOf(tool: string, input?: Record<string, unknown>): HomeAccountRight | null {
  // One tool with many actions: a search changes nothing, a receipt or a saved search is written.
  if (tool === 'aimeat_reuse') return REUSE_READS.has(String(input?.action)) ? 'read' : 'write';
  return (Object.keys(TOOLS) as HomeAccountRight[]).find(right => TOOLS[right].includes(tool)) ?? null;
}

const chosen = (rights: HomeAccountRights): HomeAccountRight[] =>
  ['read', ...(['write', 'notes', 'messages'] as const).filter(r => rights[r])];

/** The permission words of the agent that acts for a home agent: the rights', and no more than it holds at home. */
export function homeAccountWords(rights: HomeAccountRights, held: readonly string[]): string[] {
  const words = [...new Set(chosen(rights).flatMap(r => WORDS[r]))];
  return intersectScopes(words, held).filter(w => !OPERATOR_WORDS.includes(w)).sort();
}

/**
 * The words one call runs with. A search with memory:read also finds the person's own notes, so
 * without the right to them it runs without that word.
 */
export function wordsOfCall(tool: string, rights: HomeAccountRights, words: readonly string[]): string[] {
  return tool === 'aimeat_discover' && !rights.notes ? words.filter(w => w !== 'memory:read') : [...words];
}

/** The input as it runs here: a note is the person's own, never one of the agent that acts for the home agent. */
export function homeAccountInput(tool: string, input: Record<string, unknown>): Record<string, unknown> {
  return rightOf(tool) === 'notes' ? { ...input, owner_scope: true } : input;
}
