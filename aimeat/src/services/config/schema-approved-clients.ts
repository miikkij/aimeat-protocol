/**
 * @file src/services/config/schema-approved-clients.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config rows of the operator's list of approved AI programs
 *   (services/ai-tools-inventory/approved-clients.ts): the switch and the list. Its own file because
 *   schema.ts is at the line ceiling; spread into the schema after the agent policy rows.
 *
 *   AN AI MAY ONLY MAKE EACH OF THEM STRICTER (services/config/strictness.ts). Switching the list on
 *   and taking a program off it refuse more programs, so anyone who may change settings does either.
 *   Switching it off and adding a program admit more programs: an AI credential is refused that with
 *   PERSON_REQUIRED on every path that writes settings.
 * @structure APPROVED_CLIENTS_CONFIG_FIELDS
 * @usage import { APPROVED_CLIENTS_CONFIG_FIELDS } from './schema-approved-clients.js';
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial: agents.approved_clients and agents.approved_client_list
 *     (wish-varjoagenttien-kartoitus).
 */
import type { ConfigFieldShape, TightenOnly } from './field-def.js';
import { PROGRAM_ID_RE } from '../ai-tools-inventory/program-id.js';

/** The most programs the list holds. */
export const APPROVED_CLIENT_LIST_MAX = 200;

const isProgramList = (v: unknown): boolean => Array.isArray(v) && v.length <= APPROVED_CLIENT_LIST_MAX
  && v.every(s => typeof s === 'string' && PROGRAM_ID_RE.test(s));

const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);

const SWITCH_TIGHTEN: TightenOnly = {
  order: [],
  loosens: (from, to) => from === true && to === false,
  refusal: () => ({
    details: { setting: 'agents.approved_clients', from: true, to: false },
    message: 'Switching agents.approved_clients off lets every AI program sign in again, so an AI does not make that change. '
      + 'The operator makes it on the admin Config page, signed in themselves. An AI may still switch it on.',
  }),
};

const LIST_TIGHTEN: TightenOnly = {
  order: [],
  loosens: (from, to) => { const had = new Set(names(from)); return names(to).some(n => !had.has(n)); },
  refusal: () => ({
    details: { setting: 'agents.approved_client_list' },
    message: 'Adding a program to agents.approved_client_list lets one more AI program sign in, so an AI does not make that change. '
      + 'The operator makes it on the admin Config page, signed in themselves. An AI may still take a program off the list.',
  }),
};

export const APPROVED_CLIENTS_CONFIG_FIELDS: ConfigFieldShape<'approvedClients' | 'approvedClientList'>[] = [
  {
    key: 'approvedClients', dotPath: 'agents.approved_clients', envVar: 'AIMEAT_AGENT_APPROVED_CLIENTS',
    type: 'boolean', validate: v => typeof v === 'boolean', immutable: false, aiMayOnlyTighten: SWITCH_TIGHTEN,
    description: 'Only the AI programs on the list of approved programs (agents.approved_client_list) sign in to this server over MCP. '
      + 'Another program is refused when it registers, signs in or renews its connection, with a message that says who to ask. '
      + 'It decides by the name the program states, so it describes ordinary use and does not stop a program that states a false name. '
      + 'An agent connected with device authorization states no program and is not refused. Off by default: no program is refused',
  },
  {
    key: 'approvedClientList', dotPath: 'agents.approved_client_list', envVar: 'AIMEAT_AGENT_APPROVED_CLIENT_LIST',
    type: 'object', list: true, validate: isProgramList, immutable: false, aiMayOnlyTighten: LIST_TIGHTEN,
    refusal: `Each entry is a program id as the inventory of AI tools shows it: lowercase letters, digits, hyphens and dots, such as claude, claude-code or cursor. At most ${APPROVED_CLIENT_LIST_MAX} entries`,
    description: 'The approved AI programs, by the id the inventory of AI tools shows (aimeat_admin_agents with view "inventory"), such as claude, claude-code, chatgpt or cursor. '
      + 'Read only while agents.approved_clients is on. While it is on and this list is empty, no program signs in over MCP',
  },
];
