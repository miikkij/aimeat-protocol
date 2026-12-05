/**
 * @file src/mcp/oauth-approved-clients.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the MCP OAuth endpoints (mcp/oauth.ts) meet the inventory of AI tools and the
 *   operator's list of approved programs (services/ai-tools-inventory/). One function per question:
 *   statedClient names the program a client stated, with the label the node keeps for its sessions
 *   (mcp/session-platform.ts), so a registration and the agent it becomes meet in one inventory row;
 *   refuseUnapprovedClient answers the request and records the refusal when the list is on and the
 *   program is not on it; noteClient records what the node saw the program do.
 *
 *   THE REFUSAL IS AN OAUTH ERROR A PERSON CAN READ. `error_description` says the program is not
 *   approved and who to ask; `reason` carries the node's code CLIENT_NOT_APPROVED beside OAuth's own
 *   `error`. While agents.approved_clients is off nothing here refuses, and only the sighting is kept.
 * @structure statedClient · refuseUnapprovedClient · noteClient
 * @usage if (await refuseUnapprovedClient(deps, res, statedClient(client_name), 'registration')) return;
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import type { Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { approvedClientRefusal, type StatedProgram } from '../services/ai-tools-inventory/approved-clients.js';
import { noteProgram, type ProgramEvent } from '../services/ai-tools-inventory/sightings.js';
import { mcpSessionPlatform } from './session-platform.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The program a client stated: its name, and the session label the node keeps for that name. */
export function statedClient(clientName: string | null | undefined): StatedProgram {
    const name = typeof clientName === 'string' ? clientName : '';
    return name ? { name, label: mcpSessionPlatform(name, undefined) } : { name: '' };
}

/**
 * When the list of approved programs is on and the program is not on it: answer the request with
 * the refusal, record it in the inventory, and return true. Otherwise return false and send nothing.
 * `where` says which endpoint asked: a registration answers 403 access_denied, the sign-in page's
 * endpoints 403 access_denied, and a token grant 400 invalid_grant, which makes a client sign in
 * again, where the person reads the message.
 */
export async function refuseUnapprovedClient(deps: Deps, res: Response, program: StatedProgram, where: 'registration' | 'sign-in' | 'token'): Promise<boolean> {
    const refusal = approvedClientRefusal(deps.config, program);
    if (!refusal) return false;
    await noteProgram(deps, program, where === 'registration' ? 'refused-registration' : 'refused-sign-in');
    res.status(where === 'token' ? 400 : 403).json({
        error: where === 'token' ? 'invalid_grant' : 'access_denied',
        error_description: refusal.message,
        reason: refusal.code,
    });
    return true;
}

/** Record in the inventory what the node saw the program do. Never throws. */
export function noteClient(deps: Deps, program: StatedProgram, event: ProgramEvent): Promise<void> {
    return noteProgram(deps, program, event);
}
