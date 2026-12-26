/**
 * @file src/tool-catalog/definitions/network-agreement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_network_agreement: a network's agreements with other networks, decided by the
 *   hub's operator or an owner of the network's organism, or their AI (federation phase 4, 4.4, W10).
 *   One handler on the node MCP (mcp/network-agreement.ts) and the CLI dispatch, over the routes of
 *   routes/federation-peer/agreements.ts.
 * @structure NETWORK_AGREEMENT_ACTIONS · NETWORK_AGREEMENT_SCOPES · networkAgreementTools
 * @usage import { networkAgreementTools } from './definitions/network-agreement.js';
 * @version-history
 *   2026-12-26 — The description no longer names one code for everybody who does not decide.
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-23 — `ask_handover`, handover_choice, handover_accept and handover_refuse (security review portion 47).
 *   2026-12-16 — `map`, `settlement` and `agreement` take the REST routes' schemas from
 *     models/network-agreement-schemas.ts; the bounds are the same (portion 17 coherence remark 23).
 *   2026-12-16 — NETWORK_AGREEMENT_SCOPES: the list needs organism:read, every change organism:write, as the
 *     REST routes ask (security review portion 17, F-0e4baa9f97).
 *   2026-12-15 — propose takes `settlement` (federation phase 5.4).
 *   v1.1.0 — 2026-12-14 — hand_over and retire: merging two networks (4.5).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.4).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';
import { AgreementRoleMap, AgreementSettlementInput, AgreementIdInput } from '../../models/network-agreement-schemas.js';

export const NETWORK_AGREEMENT_ACTIONS = ['list', 'propose', 'approve', 'refuse', 'end', 'hand_over', 'retire', 'handover_choice', 'handover_accept', 'handover_refuse'] as const;
/**
 * The word each action needs, as routes/federation-peer/agreements.ts asks it: the list organism:read,
 * every change organism:write (read by tool-catalog/action-scopes.ts; security review portion 17, F-0e4baa9f97).
 */
export const NETWORK_AGREEMENT_SCOPES: Record<typeof NETWORK_AGREEMENT_ACTIONS[number], string> = {
  list: 'organism:read', propose: 'organism:write', approve: 'organism:write', refuse: 'organism:write',
  end: 'organism:write', hand_over: 'organism:write', retire: 'organism:write',
  handover_choice: 'organism:write', handover_accept: 'organism:write', handover_refuse: 'organism:write',
};
/** The role map and the settlement terms are the REST routes' own shapes (models/network-agreement-schemas.ts). */
const ROLE_MAP = AgreementRoleMap;

export const networkAgreementTools = [
  {
    name: 'aimeat_network_agreement',
    description: 'A network\'s agreements with other networks of AIMEAT nodes, on the hub that runs the network. An agreement lets the members of two networks connect to each other without a code for each node: both hubs sign it, and each side\'s role map says which of its own roles a role of the other network gets there, so a member of the other network never gets more than a role this network already has. Trust does not pass on: an agreement of the other network with a third network gives this network nothing. When the other network\'s withdrawals are more than 24 hours old at a member, the links across the agreement wait until they are fresh. '
      + '"list" (the default) answers the network\'s agreements, the ones that wait for a decision first; "propose" asks the hub at `partner_url` for an agreement between `network` and its network `partner_network`, with `map` (their role id → our role id) and `valid_days` (default 365); "approve" approves the proposal `agreement` with this network\'s `map`; "refuse" refuses it; "end" ends an active one, and the members of both networks drop the links across it at their next round. '
      + 'MERGING TWO NETWORKS: "hand_over" hands this network over to the partner of the active `agreement`: its members join the partner network at their next round with no code, each in the role the partner\'s map gives its role, and say so here; the network\'s members in `list` of aimeat_federation_network show `moved_to`; "retire" then withdraws the memberships that moved and answers how many are left to move. An agreement holds one handover: HANDOVER_CROSSED says that the other network handed itself over to this one first. The people\'s homes move one person at a time with aimeat_account_move. '
      + 'WHEN A HANDOVER NAMES THIS NETWORK, the other network\'s servers join at once, unless the agreement has `ask_handover` true: then the handover waits for this network\'s decider and no server joins before the yes. Set it with "propose" or "approve", or on an active agreement with "handover_choice"; it is this network\'s own setting and the other network is not asked. A waiting handover comes first in "list", with `handover_waits`: how many servers would join (`joining`) and in which roles. "handover_accept" lets them join, each by itself within minutes, and is final: to stop after it, end the agreement and withdraw the ones that joined. "handover_refuse" lets none join, and the other network is told; it can be accepted later. '
      + 'The hub\'s operator decides, or an owner of the network\'s organism, in person or through their AI holding organism:write; anyone else is refused. A member connects across an agreement with aimeat_federation_network action "connect" and `agreement`. The same as GET and POST /v1/federation/networks/{id}/agreements and POST /v1/federation/agreements/{id}/approve, /refuse, /end, /hand-over, /retire, /handover-choice (PUT), /handover-accept and /handover-refuse.',
    caller: 'agent', othersText: 'always',
    visibility: agentEverywhere,
    annotations: { title: 'Network agreements', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    scope: 'organism:read',
    surfaces: ['agent'],
    input: {
      action: { type: 'string', enum: [...NETWORK_AGREEMENT_ACTIONS], description: 'list (the default), propose, approve, refuse, end, hand_over, retire, handover_choice, handover_accept or handover_refuse.', zod: z.enum(NETWORK_AGREEMENT_ACTIONS) },
      network: { type: 'string', description: 'For list and propose: this hub\'s network id.', zod: z.string().min(2).max(48) },
      agreement: { type: 'string', description: 'For every action but list and propose: the agreement id, as list shows it.', zod: AgreementIdInput },
      ask_handover: { type: 'boolean', description: 'For propose, approve and handover_choice: true when a handover of the other network to this one waits for this network\'s decider, false (the default) when its servers join at once.', zod: z.boolean() },
      partner_url: { type: 'string', description: 'For propose: the address of the other network\'s hub.', zod: z.string().min(1).max(500) },
      partner_network: { type: 'string', description: 'For propose: the other network\'s id on its hub.', zod: z.string().min(2).max(48) },
      map: { type: 'object', description: 'For propose and approve: this network\'s role map, { "<their role id>": "<our role id>" }: what a member of the other network with that role gets here. Only roles named here connect.', zod: ROLE_MAP },
      valid_days: { type: 'number', description: 'For propose: how long the agreement holds, in days (1 to 3650, default 365).', zod: z.number().int().min(1).max(3650) },
      settlement: { type: 'object', description: 'For propose: how the members of the two networks settle work between their servers: { "period_days": the length of the period a money statement covers (1 to 366, default 30), "cap_morsels": the most morsels a server credits in one period for work a server of the other network asked for (optional) }. Signed with the agreement.', zod: AgreementSettlementInput },
    },
  },
] as const satisfies readonly AimeatToolDefinition[];
