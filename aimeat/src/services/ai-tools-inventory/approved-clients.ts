/**
 * @file src/services/ai-tools-inventory/approved-clients.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's list of approved AI programs. While agents.approved_clients is on,
 *   a program whose stated name is not on agents.approved_client_list is refused where it connects
 *   over MCP OAuth: at registration, at the sign-in and at each token grant (mcp/oauth.ts asks
 *   here). The refusal says who to ask. While the setting is off, the default, nothing is refused.
 *
 *   WHAT IT DECIDES BY. The name the program states, compared as the inventory's program id
 *   (program-id.ts). A program that states another program's name passes, so the list holds
 *   ordinary use to the approved programs and does not stop a deliberate forger. An agent that
 *   connects by device authorization states no program when it asks, and is not judged here.
 * @structure ApprovedClientsConfig · CLIENT_NOT_APPROVED · programApproved · refusalText · approvedClientRefusal
 * @usage const refusal = approvedClientRefusal(config, { name: clientName, label });
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import type { AimeatConfig } from '../../config.js';
import { programIdOf, programNameOf } from './program-id.js';

export type ApprovedClientsConfig = Pick<AimeatConfig, 'approvedClients' | 'approvedClientList'> & { operator?: Partial<Pick<AimeatConfig['operator'], 'name' | 'email'>> };

export const CLIENT_NOT_APPROVED = 'CLIENT_NOT_APPROVED';

/** A program as it stated itself: its name, and the label the node keeps for it when that differs. */
export interface StatedProgram { name: string; label?: string }

/** The inventory id of a stated program: its label when the node has one, else its name. */
export function statedProgramId(p: StatedProgram): string {
    return programIdOf(p.label || p.name);
}

/** True while the list is off, and for a program on it. */
export function programApproved(config: ApprovedClientsConfig, p: StatedProgram): boolean {
    if (!config.approvedClients) return true;
    const id = statedProgramId(p);
    return id !== '' && (config.approvedClientList ?? []).some(entry => programIdOf(entry) === id);
}

/** Who a person asks for permission: the operator's name and address when the node states them. */
function whoToAsk(config: ApprovedClientsConfig): string {
    const name = (config.operator?.name ?? '').trim();
    const email = (config.operator?.email ?? '').trim();
    if (name && email) return `${name} (${email})`;
    if (name || email) return name || email;
    return 'the people who run this server';
}

/** What a program that is not on the list is told, whether or not the list is on now: the operator's page shows it. */
export function refusalText(config: ApprovedClientsConfig, p: StatedProgram): string {
    const shown = programNameOf(p.name) || 'This program';
    const id = statedProgramId(p);
    return `This server connects only the AI programs its operator approved, and "${shown}" is not one of them. `
        + `Ask ${whoToAsk(config)} to approve it${id ? ` (program id "${id}")` : ''}. Nothing is wrong with your account.`;
}

/** Null when the program may connect; else the refusal a person and a program can both read. */
export function approvedClientRefusal(config: ApprovedClientsConfig, p: StatedProgram): { code: typeof CLIENT_NOT_APPROVED; message: string } | null {
    if (programApproved(config, p)) return null;
    return { code: CLIENT_NOT_APPROVED, message: refusalText(config, p) };
}
