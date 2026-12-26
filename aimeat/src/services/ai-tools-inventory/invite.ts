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
 *
 *   THE INVITATION STAYS UNTIL IT IS ANSWERED. Beside the notification, which a person can wave
 *   away, each account keeps its open invitations in its service namespace (`ai-tool-invites.list`,
 *   services/service-records.ts), so the Connect your AI page shows them. An invitation leaves the
 *   list when the person has an agent that states the program, or when they dismiss it. At most
 *   MAX_OPEN_INVITATIONS per account; the oldest goes first.
 * @structure MAX_INVITED · ToolInvitation · InviteResult · inviteToConnect · readInvitations · dismissInvitation
 * @usage const out = await inviteToConnect({ storage, config }, { program: 'cursor', owners: ['alice'] });
 * @version-history
 *   v1.1.1 — 2026-12-26 — The open invitations are changed from the list stored at the write
 *     (changeInvitations), so an invitation and a dismissal at the same moment keep both (security
 *     review portion 70, F-9cf3bd01d2). An emptied list stays as an empty record.
 *   v1.1.0 — 2026-12-05 — The open invitations of an account are kept and read (readInvitations,
 *     dismissInvitation), for the Connect your AI page.
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { notify } from '../notify.js';
import { serviceRecords } from '../service-records.js';
import { localAccountOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { PROGRAM_ID_RE, programIdOf, programNameOf } from './program-id.js';
import { updateInventory, upsertRow, UNCHANGED } from './internal/record.js';
import { readFoldedInventory } from './view.js';

/** The most accounts one call invites. */
export const MAX_INVITED = 50;
/** The most open invitations one account keeps. */
const MAX_OPEN_INVITATIONS = 20;
/** Where a person connects an AI program to their account. */
export const CONNECT_PAGE = '/v1/profile?tab=mcp';

type Deps = { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> };
type Refusal = { ok: false; status: 400 | 404; code: 'INVALID_INPUT' | 'NOT_FOUND'; message: string };

/** One open invitation of an account: the program, its shown name and when the operator asked. */
export interface ToolInvitation { program: string; name: string; invited_at: string }

function parseInvitations(v: unknown): ToolInvitation[] {
    const list = Array.isArray((v as { invitations?: unknown } | null)?.invitations) ? (v as { invitations: unknown[] }).invitations : [];
    const out: ToolInvitation[] = [];
    for (const item of list) {
        const i = item as Partial<ToolInvitation> | null;
        if (i && typeof i.program === 'string' && PROGRAM_ID_RE.test(i.program) && typeof i.invited_at === 'string') {
            out.push({ program: i.program, name: programNameOf(i.name) || i.program, invited_at: i.invited_at });
        }
    }
    return out;
}

const invites = (storage: Storage) => serviceRecords<ToolInvitation[]>(storage, 'ai-tool-invites.', { parse: parseInvitations });
const ghiiOf = (deps: Deps, account: string): string => `${account}@${deps.config.nodeId}`;

/**
 * Change the account's open invitations from the list stored when the write happens, not from a list
 * read earlier (services/service-records.ts update): an invitation the operator sends while the person
 * dismisses another, or the other way round, keeps both changes (security review portion 70,
 * F-9cf3bd01d2). `change` may run more than once. Answers the list as stored. An emptied list is kept
 * as an empty record, because a delete is not made on a version.
 */
async function changeInvitations(deps: Deps, account: string, change: (live: ToolInvitation[]) => ToolInvitation[]): Promise<ToolInvitation[]> {
    // The stored value is an object, so the list can gain a field later without a migration.
    const records = serviceRecords<{ invitations: ToolInvitation[] }>(deps.storage, 'ai-tool-invites.', { parse: v => ({ invitations: parseInvitations(v) }) });
    const stored = await records.update(ghiiOf(deps, account), 'list', live => ({ invitations: change(live?.invitations ?? []) }));
    return stored.invitations;
}

/**
 * The account's open invitations, newest first. An invitation whose program one of the person's
 * agents states now is answered: it is left out and removed.
 */
export async function readInvitations(deps: Deps, account: string): Promise<ToolInvitation[]> {
    const stored = (await invites(deps.storage).get(ghiiOf(deps, account), 'list')) ?? [];
    if (!stored.length) return [];
    const agents = (await deps.storage.getAgentsByOwners([account]))[account] ?? [];
    const connected = new Set(agents.map(a => programIdOf(a.mcpClient || a.platform || '')).filter(Boolean));
    let open = stored.filter(i => !connected.has(i.program));
    if (open.length !== stored.length) open = await changeInvitations(deps, account, live => live.filter(i => !connected.has(i.program)));
    return [...open].sort((a, b) => b.invited_at.localeCompare(a.invited_at));
}

/** The person waves one invitation away. True when there was one. */
export async function dismissInvitation(deps: Deps, account: string, program: unknown): Promise<boolean> {
    const id = programIdOf(program);
    const stored = (await invites(deps.storage).get(ghiiOf(deps, account), 'list')) ?? [];
    if (!id || !stored.some(i => i.program === id)) return false;
    await changeInvitations(deps, account, live => live.filter(i => i.program !== id));
    return true;
}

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
export async function inviteToConnect(deps: Deps, input: { program?: unknown; owners?: unknown }, now: Date = new Date()): Promise<InviteResult | Refusal> {
    const { storage } = deps;
    const id = programIdOf(input.program);
    if (!id) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'program is required: the program id of an inventory row.' };
    const named = Array.isArray(input.owners) ? input.owners.filter((o): o is string => typeof o === 'string' && o.trim() !== '').map(o => o.trim()) : [];
    if (!named.length || named.length > MAX_INVITED) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: `owners is required: 1 to ${MAX_INVITED} account names of this server.` };
    }
    const row = (await readFoldedInventory(deps)).rows.find(r => r.id === id);
    if (!row) return { ok: false, status: 404, code: 'NOT_FOUND', message: `No program "${id}" in the inventory.` };

    const at = now.toISOString();
    const owners: InviteResult['owners'] = [];
    const told = new Set<string>();
    for (const given of named) {
        const account = localAccountOf(given);
        const owner = account ? await storage.getOwner(account) : null;
        if (!account || !owner || owner.disabledAt) { owners.push({ owner: given, result: 'not_found' }); continue; }
        if (!told.has(account)) {
            told.add(account);
            await changeInvitations(deps, account, live =>
                [...live.filter(i => i.program !== id), { program: id, name: row.name, invited_at: at }].slice(-MAX_OPEN_INVITATIONS));
            await notify(storage, ghiiOf(deps, account), {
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
