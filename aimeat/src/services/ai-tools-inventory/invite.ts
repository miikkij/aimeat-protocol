/**
 * @file src/services/ai-tools-inventory/invite.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The path from an inventory row to a managed agent: the operator asks named people
 *   to connect the program to their own account. Each gets one notification in their language
 *   that names the program and opens the page where a person connects an AI (/v1/profile?tab=mcp);
 *   the program then signs in as an agent the person approved, with the permissions they chose.
 *   The node connects nothing for anyone: the person does, or leaves it.
 *
 *   The operator names the accounts. The inventory holds no person for a row, so it cannot say who
 *   uses a program; a team lead who asked for names in the team onboarding can.
 * @structure MAX_INVITED · InviteResult · inviteToConnect
 * @usage const out = await inviteToConnect({ storage, config }, { program: 'cursor', owners: ['alice'] });
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { notify } from '../notify.js';
import { localAccountOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { programIdOf } from './program-id.js';
import { updateInventory, upsertRow, UNCHANGED } from './record.js';
import { readFoldedInventory } from './view.js';

/** The most accounts one call invites. */
export const MAX_INVITED = 50;
/** Where a person connects an AI program to their account. */
export const CONNECT_PAGE = '/v1/profile?tab=mcp';

type Refusal = { ok: false; status: 400 | 404; code: 'INVALID_INPUT' | 'NOT_FOUND'; message: string };

export interface InviteResult {
    ok: true;
    program: string;
    name: string;
    connect_url: string;
    /** One line per named account: `invited`, or `not_found` for a name that is no active account of this node. */
    owners: { owner: string; result: 'invited' | 'not_found' }[];
    invited: number;
}

/** Invite the named accounts to connect one program of the inventory. */
export async function inviteToConnect(
    deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> }, input: { program?: unknown; owners?: unknown }, now: Date = new Date(),
): Promise<InviteResult | Refusal> {
    const { storage, config } = deps;
    const id = programIdOf(input.program);
    if (!id) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'program is required: the program id of an inventory row.' };
    const named = Array.isArray(input.owners) ? input.owners.filter((o): o is string => typeof o === 'string' && o.trim() !== '').map(o => o.trim()) : [];
    if (!named.length || named.length > MAX_INVITED) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: `owners is required: 1 to ${MAX_INVITED} account names of this server.` };
    }
    const row = (await readFoldedInventory(deps)).rows.find(r => r.id === id);
    if (!row) return { ok: false, status: 404, code: 'NOT_FOUND', message: `No program "${id}" in the inventory.` };

    const owners: InviteResult['owners'] = [];
    const told = new Set<string>();
    for (const given of named) {
        const account = localAccountOf(given);
        const owner = account ? await storage.getOwner(account) : null;
        if (!account || !owner || owner.disabledAt) { owners.push({ owner: given, result: 'not_found' }); continue; }
        if (!told.has(account)) {
            told.add(account);
            await notify(storage, `${account}@${config.nodeId}`, {
                type: 'ai_tool_invite',
                title: `Connect ${row.name} to your account`,
                body: `The people who run this server ask you to connect ${row.name} to your account here, so that it works with your permissions. Open "Connect your AI" and follow the steps for ${row.name}.`,
                link: CONNECT_PAGE,
                i18n: { key: 'ai_tool_invite', vars: { program: row.name } },
            });
        }
        owners.push({ owner: account, result: 'invited' });
    }
    if (told.size) {
        const at = now.toISOString();
        try {
            await updateInventory(deps, (inv) => {
                // A row only the agents make is kept from here on, so the invitation has a row to stand on.
                const hit = upsertRow(inv, row.name, row.first_seen, { state: row.state, source: 'agent' }, id);
                if (!hit) return UNCHANGED;
                if (hit.made) hit.row.last_seen = row.last_seen;
                hit.row.invited_at = at;
                return inv;
            });
        } catch (err) {
            // The people were told; only the row's mark is missing.
            logger.warn('ai-tools inventory: an invitation was sent and its time was not kept', { program: id, error: String(err) });
        }
    }
    return { ok: true, program: id, name: row.name, connect_url: CONNECT_PAGE, owners, invited: told.size };
}
