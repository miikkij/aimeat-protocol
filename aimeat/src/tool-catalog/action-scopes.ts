/**
 * @file src/tool-catalog/action-scopes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The permission word each ACTION of a grouped tool needs, for the tools whose actions
 *   need different words.
 *
 *   TOOL_SCOPES (scopes.ts) maps one word per tool, and the node offers a tool only to an agent that
 *   holds it. aimeat_app_manage cannot live under one word: its reads (versions, lineage, agent
 *   status) need none, and before it existed an agent with only memory:read was offered the versions
 *   tool and an agent with only the signals words the visitors tools. So the tool is offered to
 *   every agent (it is in SCOPE_EXEMPT_TOOLS with that reason), and its handler asks this table
 *   for the word of the action it was called with, on every interface that runs the handler.
 * @structure TOOL_ACTION_SCOPES · requiredScopeForAction · actionScopeWords
 * @usage
 *   const word = requiredScopeForAction('aimeat_app_manage', 'settings'); // 'app:write'
 * @version-history
 *   2026-12-24 — aimeat_reuse: each action's word (definitions/reuse.ts).
 *   2026-12-24 — aimeat_ai_permission: read needs organism:read, the rest organism:write (definitions/ai-permission.ts).
 *   2026-12-24 — aimeat_team_tools: read needs organism:read, the rest organism:write (definitions/team-tools.ts).
 *   2026-12-24 — aimeat_team_handover: read needs organism:read, the rest organism:write (definitions/team-handover.ts).
 *   2026-12-24 — aimeat_team_unit: read needs organism:read, the rest organism:write (definitions/team-unit.ts).
 *   2026-12-24 — aimeat_team_proposal: list needs organism:read, the rest organism:write (definitions/team-work.ts).
 *   2026-12-23 — aimeat_learned_rule: approve, decline, confirm and remove need rules:approve, the rest
 *     rules:write (definitions/learned-rules.ts).
 *   2026-12-23 — aimeat_matter: agree needs matters:agree, the rest matters:write (definitions/matters.ts).
 *   2026-12-23 — aimeat_work_dispute: its read needs work:read, its moves work:request or work:accept
 *     (definitions/work-dispute.ts WORK_DISPUTE_ACTIONS).
 *   2026-12-16 — aimeat_publication and aimeat_publication_follow: reads memory:read, changes memory:write or
 *     social:write, as routes/federation-peer/publications.ts asks (definitions/publication.ts).
 *   2026-12-16 — aimeat_network_agreement: its list needs organism:read, its changes organism:write, as
 *     routes/federation-peer/agreements.ts asks (security review portion 17, F-0e4baa9f97).
 *   2026-12-05 — aimeat_finance_invoice: its reads need finance:read, the rest finance:write, as
 *     routes/finance.ts asks (definitions/finance.ts FINANCE_INVOICE_ACTIONS).
 *   2026-11-19 — aimeat_calibrator: its reads need memory:read-as-owner (the tool's own word), its
 *     changes memory:write-as-owner as well (definitions/calibrator.ts CALIBRATOR_ACTIONS).
 *   2026-11-19 — aimeat_kyc_settings: risk_assessment and dpia_draft need compliance:read (GET routes), from
 *     the same table.
 *   2026-11-19 — aimeat_kyc_customer and aimeat_kyc_settings: their reads need compliance:read, the rest
 *     compliance:write, as routes/kyc/routes.ts asks (definitions/kyc.ts KYC_CUSTOMER_ACTIONS, KYC_SETTINGS_ACTIONS).
 *   2026-11-07 — aimeat_receiver: its reads and propose need receivers:read, the rest receivers:manage
 *     (definitions/receivers.ts RECEIVER_ACTIONS).
 *   2026-11-07 — aimeat_csm: its reads need none, its writes csm:write (definitions/csm.ts CSM_ACTIONS).
 *   2026-09-27 — Agent-facing texts use industry terms: door, surface and the house became endpoint, tool, interface, page or this server (docs/coding-guidelines/shell-and-git.md).
 *   v1.0.0 — 2026-09-27 — Initial, for aimeat_app_manage.
 */
import { APP_MANAGE_ACTIONS } from './definitions/app-manage.js';
import { CSM_ACTIONS } from './definitions/csm.js';
import { RECEIVER_ACTIONS } from './definitions/receivers.js';
import { MANDATE_ACTIONS } from './definitions/mandate.js';
import { CALIBRATOR_ACTIONS } from './definitions/calibrator.js';
import { KYC_CUSTOMER_ACTIONS, KYC_SETTINGS_ACTIONS } from './definitions/kyc.js';
import { FINANCE_INVOICE_ACTIONS } from './definitions/finance.js';
import { NETWORK_AGREEMENT_SCOPES } from './definitions/network-agreement.js';
import { PUBLICATION_SCOPES, FOLLOW_SCOPES } from './definitions/publication.js';
import { MATTER_ACTION_SCOPES } from './definitions/matters.js';
import { LEARNED_RULE_ACTION_SCOPES } from './definitions/learned-rules.js';
import { REUSE_ACTIONS } from './definitions/reuse.js';
import { TEAM_PROPOSAL_ACTION_SCOPES } from './definitions/team-work.js';
import { TEAM_UNIT_ACTION_SCOPES } from './definitions/team-unit.js';
import { TEAM_HANDOVER_ACTION_SCOPES } from './definitions/team-handover.js';
import { TEAM_TOOLS_ACTION_SCOPES } from './definitions/team-tools.js';
import { AI_PERMISSION_ACTION_SCOPES } from './definitions/ai-permission.js';
import { WORK_DISPUTE_ACTIONS } from './definitions/work-dispute.js';

/** tool → action → permission word (null: the action needs none). Built from each tool's own table. */
export const TOOL_ACTION_SCOPES: Record<string, Record<string, string | null>> = {
    aimeat_app_manage: Object.fromEntries(Object.entries(APP_MANAGE_ACTIONS).map(([a, spec]) => [a, spec.scope])),
    aimeat_csm: Object.fromEntries(Object.entries(CSM_ACTIONS).map(([a, spec]) => [a, spec.scope])),
    aimeat_receiver: Object.fromEntries(Object.entries(RECEIVER_ACTIONS).map(([a, spec]) => [a, spec.scope])),
    aimeat_mandate: Object.fromEntries(Object.entries(MANDATE_ACTIONS).map(([a, spec]) => [a, spec.scope])),
    aimeat_calibrator: Object.fromEntries(Object.entries(CALIBRATOR_ACTIONS).map(([a, spec]) => [a, spec.scope])),
    aimeat_reuse: Object.fromEntries(Object.entries(REUSE_ACTIONS).map(([a, spec]) => [a, spec.scope])),
    aimeat_kyc_customer: { ...KYC_CUSTOMER_ACTIONS },
    aimeat_kyc_settings: { ...KYC_SETTINGS_ACTIONS },
    aimeat_finance_invoice: { ...FINANCE_INVOICE_ACTIONS },
    aimeat_network_agreement: { ...NETWORK_AGREEMENT_SCOPES },
    aimeat_publication: { ...PUBLICATION_SCOPES },
    aimeat_publication_follow: { ...FOLLOW_SCOPES },
    aimeat_matter: { ...MATTER_ACTION_SCOPES },
    aimeat_learned_rule: { ...LEARNED_RULE_ACTION_SCOPES },
    aimeat_team_proposal: { ...TEAM_PROPOSAL_ACTION_SCOPES },
    aimeat_team_unit: { ...TEAM_UNIT_ACTION_SCOPES },
    aimeat_team_handover: { ...TEAM_HANDOVER_ACTION_SCOPES },
    aimeat_team_tools: { ...TEAM_TOOLS_ACTION_SCOPES },
    aimeat_ai_permission: { ...AI_PERMISSION_ACTION_SCOPES },
    // The routes take any of the work words; this is the one the owner is asked for when none is held.
    aimeat_work_dispute: Object.fromEntries(Object.entries(WORK_DISPUTE_ACTIONS).map(([a, spec]) => [a, a === 'read' ? 'work:read' : spec.side === 'provider' ? 'work:accept' : 'work:request'])),
};

/** The word an action needs; null when it needs none or the tool/action is not in the table. */
export function requiredScopeForAction(tool: string, action: string): string | null {
    return TOOL_ACTION_SCOPES[tool]?.[action] ?? null;
}

/** Every word some action asks for, for the scope-parity gate. */
export function actionScopeWords(): Array<{ tool: string; action: string; word: string }> {
    const out: Array<{ tool: string; action: string; word: string }> = [];
    for (const [tool, actions] of Object.entries(TOOL_ACTION_SCOPES)) {
        for (const [action, word] of Object.entries(actions)) if (word) out.push({ tool, action, word });
    }
    return out;
}
