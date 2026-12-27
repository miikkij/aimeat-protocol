/**
 * @file src/services/config/internal/schema-approved-clients.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config rows of the operator's list of approved AI programs
 *   (services/ai-tools-inventory/approved-clients.ts): the switch and the list. Its own file because
 *   schema.ts is at the line ceiling; spread into the schema after the agent policy rows.
 * @structure APPROVED_CLIENTS_CONFIG_FIELDS
 * @usage import { APPROVED_CLIENTS_CONFIG_FIELDS } from './schema-approved-clients.js';
 * @version-history
 *   2026-12-24 — An operator's agent with the operator permission changes both either way (security review,
 *     item 50.5a; Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-05 — Initial: agents.approved_clients and agents.approved_client_list
 *     (wish-varjoagenttien-kartoitus).
 */
import type { ConfigFieldShape } from '../field-def.js';
import { PROGRAM_ID_RE } from '../../ai-tools-inventory/program-id.js';

/** The most programs the list holds. */
export const APPROVED_CLIENT_LIST_MAX = 200;

const isProgramList = (v: unknown): boolean => Array.isArray(v) && v.length <= APPROVED_CLIENT_LIST_MAX
  && v.every(s => typeof s === 'string' && PROGRAM_ID_RE.test(s));

export const APPROVED_CLIENTS_CONFIG_FIELDS: ConfigFieldShape<'approvedClients' | 'approvedClientList'>[] = [
  {
    key: 'approvedClients', dotPath: 'agents.approved_clients', envVar: 'AIMEAT_AGENT_APPROVED_CLIENTS',
    type: 'boolean', validate: v => typeof v === 'boolean', immutable: false,
    description: 'Only the AI programs on the list of approved programs (agents.approved_client_list) sign in to this server over MCP. '
      + 'Another program is refused when it registers, signs in or renews its connection, with a message that says who to ask. '
      + 'It decides by the name the program states, so it describes ordinary use and does not stop a program that states a false name. '
      + 'An agent connected with device authorization states no program and is not refused. Off by default: no program is refused',
  },
  {
    key: 'approvedClientList', dotPath: 'agents.approved_client_list', envVar: 'AIMEAT_AGENT_APPROVED_CLIENT_LIST',
    type: 'object', list: true, validate: isProgramList, immutable: false,
    refusal: `Each entry is a program id as the inventory of AI tools shows it: lowercase letters, digits, hyphens and dots, such as claude, claude-code or cursor. At most ${APPROVED_CLIENT_LIST_MAX} entries`,
    description: 'The approved AI programs, by the id the inventory of AI tools shows (aimeat_admin_agents with view "inventory"), such as claude, claude-code, chatgpt or cursor. '
      + 'Read only while agents.approved_clients is on. While it is on and this list is empty, no program signs in over MCP',
  },
];
