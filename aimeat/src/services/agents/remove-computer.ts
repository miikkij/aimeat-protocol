/**
 * @file src/services/agents/remove-computer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Remove one of the owner's connectors (a computer that runs agents) and end the
 *   credentials of the agents on it. DELETE /v1/agents/v2/connectors/:id and the MCP tool
 *   aimeat_connector_remove both call this.
 *
 *   WHY THE CREDENTIALS END. Until 2026-12-29 the removal deleted the connector's row only. The keys and
 *   tokens on the computer's disk stayed valid, a device token for 90 days, so a computer that was sold
 *   or lost went on acting as the owner's agents after the owner had removed it.
 *
 *   WHICH AGENTS. The ones the connector record and the live tunnel place on this connector
 *   (services/connector/registry.ts listConnectors): an agent seen on another connector is on that one's
 *   row. An older agent that signed in on another computer later kept the token of this one, so every
 *   sign-in of it ends too and it signs in again (`signed_in_before`); so does an agent whose present key is
 *   on this computer too. An agent an operator service made
 *   holds the service's key, which no person's computer holds, so it is left alone and named in
 *   `not_ended`. An agent that got another key while this ran has moved away and is left alone, unless this
 *   computer's row still names it: then the call answers RETRY with the row in place.
 *   The agents that the agents here made are named in `made_there` when nothing says where their keys are.
 *
 *   WHERE THE AGENTS GO, BY WHO REMOVES THE CONNECTOR.
 *   - The owner in person: a key-and-card agent (identityVersion 2) is put back to waiting (no key, no
 *     enrolment), so the next connector that connects is offered it (services/agent/pending-enrolment.ts).
 *   - An agent holding agent:write: the credentials end in the same way, and the agent is NOT put back to
 *     waiting. Moving an agent to a connector is the owner in person (routes/agents-v2/move.ts), and a
 *     waiting agent is given to whichever connector connects next, so an agent could otherwise remove
 *     another computer and receive the keys, and with them the permissions, of the agents on it. The key
 *     is replaced by one nobody holds, and the owner moves the agent. An agent that had no key yet and
 *     waited for this connector goes on waiting for it, for the same reason.
 *   - An agent whose approval was given with an access token that ended since is not put back to waiting
 *     either: this removal does not renew an approval that somebody ended.
 *   - An older agent (identityVersion 1) has no enrolment. It signs in again with device authorization.
 *   A connector's anchor does no work and exists for this one connector: it is deleted when the owner
 *   removes the connector in person, and loses its credentials when an agent does.
 *
 *   ORDER. The anchors end first, because an anchor takes on agents. Then every other credential on the
 *   connector ends, each key replaced by one nobody holds, and the row is read again until it names nobody
 *   new, so an agent that arrived meanwhile ends too. The agents of `signed_in_before` come after the ones on the
 *   row: the row finds them by a key that ends here, so a call sent again could not. Only then are the agents
 *   put back to waiting: a waiting agent is offered to a connector as it connects, and a connected one that
 *   still held one good credential would connect again and receive the others. The row is deleted last, so a
 *   failure midway leaves the connector in the list and the removal can be run again.
 *
 *   A CONNECTED CONNECTOR is refused (409 CONNECTOR_ONLINE) unless the caller passes `connected`. A lost
 *   computer that is still on has to be removable, and its tunnel closes with its agents' credentials.
 *   AN AGENT'S REMOVAL IS A LINE IN THE ACCOUNT'S HISTORY (services/agent-record/act-feed.ts).
 *
 *   A COMPUTER THE OPERATOR RUNS (services/operator/hosted-computers.ts) ends through endComputer(), the part of
 *   the removal that follows the checks. When only its key is replaced (`keepConnector`), its row stays and its
 *   agents wait for the same connector. Another process may finish that replacement at the same time, and the new
 *   computer then takes the agents on: `still` is asked after the agents are read and before each key ends, so a
 *   key given to the new computer is never ended (each cut is made only on the key that was read).
 * @structure ComputerRemoveOptions · ComputerRemoved · putToWait() · removeComputer() · endComputer() · madeThere() · endOn()
 * @usage const out = await removeComputer({ config, storage }, caller, id, { connected, inPerson, approvedByPat });
 * @version-history
 *   2026-12-30 — A key that changed on this computer during the removal stops it (RETRY); the other computer of an
 *     agent that worked here before keeps its files, and such an agent ends last; `made_there` (security reading of the customer's own computer).
 *   2026-12-29 — endComputer(): the operator ends a computer it runs for the account, or replaces its key
 *     (consumer accounts phase 9), and stops when `still` says no. An agent put back to waiting there keeps the access token its approval stands on.
 *   2026-12-29 — The row is read again until it names nobody new; the sign-in an older agent left on the computer
 *     ends too; an agent that removes keeps the waiting agents for the owner (security reading of the removal).
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts, phase 8).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { generateKeyPair } from '../../auth/keypair.js';
import { endAgentCredentials, newAgentKey } from '../agent/credential-cut.js';
import { recordAgentAct } from '../agent-record/act-feed.js';
import { clearWanted, findConnector, forgetConnector, listConnectors, resetConnector, setWanted, type ConnectorView } from '../connector/registry.js';
import { serviceKeyRefusal } from '../operator-services-record/service-key.js';
import { patStillLive } from '../owner/pat-approvals.js';
import { nodeContext } from '../node/context.js';
import { emitChange } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import { removeAgent } from './remove-agent.js';
import { buildGAII, parseGAII } from '../../utils/gaii.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';

export interface ComputerRemoveOptions {
    /** The connector may be connected right now. */
    connected?: boolean;
    /**
     * The account holder removes it in person, so its agents wait for the next connector and its anchors
     * are deleted (see the header). Never true for an MCP call, whatever credential that session stands on.
     */
    inPerson: boolean;
    /**
     * The access token the caller's session stands on (services/owner/pat-approvals.ts approvingPat), or null.
     * Left out, each agent keeps the token its own approval stands on, so revoking that token still ends it.
     */
    approvedByPat?: string | null;
}

/** Who ends the credentials: the account, and the exact principal that acts. */
type Ender = Pick<CallerContext, 'owner' | 'principal'>;
type EndOptions = Pick<ComputerRemoveOptions, 'inPerson' | 'approvedByPat'> & {
    /** Keep the connector's row, and let its agents wait for this same connector. */
    keepConnector?: boolean;
    /** Whether what the caller ends is still there to end. Left out, it always is. */
    still?: () => Promise<boolean>;
};

const overtaken = { ok: false as const, status: 503, code: 'RETRY', message: 'The computer changed while its keys were ended. Send the same call again.' };

export interface ComputerRemoved {
    forgotten: true;
    /** The agents whose credentials ended, the anchors among them. */
    keys_ended: string[];
    /** Of those, the ones that get a new key from the next connector that connects. */
    waiting_for_computer: string[];
    /** Of those, the ones the owner moves to another connector themselves (an agent removed this one). */
    owner_moves: string[];
    /** Of those, the older agents that sign in again. */
    sign_in_again: string[];
    /** Agents on it whose key an operator service holds: this removal did not end it. */
    not_ended: string[];
    /**
     * Agents that the agents on it made, that no other computer has, and whose keys go on working: their key
     * may be on this computer. The owner decides on them (a new key or a delete on the Agents page).
     */
    made_there: string[];
}

export type ComputerRemoveResult =
    | { ok: true; data: ComputerRemoved }
    | { ok: false; status: number; code: string; message: string };

/** How many times the row is read again for agents that arrived during the removal. */
const MAX_ROUNDS = 5;

/**
 * End every credential of one agent as it was read. Answers the key it has now, which nobody holds, or
 * null when the agent is gone or got another key since. `tunnel` is what its connection is told: 'moved'
 * makes the connector on this computer forget the agent, 'rekeyed' leaves its files and settings on the
 * other computer it works on now.
 */
async function cutAgent(storage: Storage, agent: AgentRecord, tunnel: 'moved' | 'rekeyed'): Promise<string | null> {
    const key = (await generateKeyPair()).publicKey;
    const cut = await endAgentCredentials(storage, agent.gaii, {
        key,
        onlyIfKey: agent.publicKey,
        // Nobody holds the agent now, so every delivery target of it ends, as at a move: a target posts the
        // agent's turns to an address the removed computer may have chosen.
        holderChanged: true,
        tunnel,
    });
    return cut.ended ? key : null;
}

/** Put an agent whose key ended back to waiting. False when it got another key meanwhile (the owner moved it). */
export async function putToWait(storage: Storage, gaii: string, cutKey: string, approvedByPat?: string | null): Promise<boolean> {
    // The approval the next key stands on is this removal's, as at a move (routes/agents-v2/move.ts).
    return !!(await storage.updateAgent(gaii, { ...newAgentKey(''), enrolledAt: null, cardJws: null, cardIssuedAt: null, ...(approvedByPat === undefined ? {} : { approvedByPat }) }, { publicKey: cutKey }));
}

/**
 * Remove the connector `idOrName` of the caller's account and end the credentials of the agents on it.
 * The caller already holds what the entry point asks (the owner, or agent:write).
 */
export async function removeComputer(
    deps: { config: AimeatConfig; storage: Storage }, caller: CallerContext, idOrName: string, opts: ComputerRemoveOptions,
): Promise<ComputerRemoveResult> {
    const row = await findConnector(deps, caller.owner, idOrName);
    if (row === 'ambiguous') return { ok: false, status: 409, code: 'AMBIGUOUS_CONNECTOR', message: 'More than one of your connectors has that name. Name it by its id.' };
    // A computer chooses its own id, so one computer's id can be another one's name.
    const wanted = idOrName.trim().toLowerCase();
    if (row && row.id === idOrName.trim() && (await listConnectors(deps, caller.owner)).some(c => c.id !== row.id && c.name?.toLowerCase() === wanted)) {
        return { ok: false, status: 409, code: 'AMBIGUOUS_CONNECTOR', message: 'That is the id of one of your connectors and the name of another. Give the second one another name first.' };
    }
    if (!row) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'You have no such connector.' };
    if (row.online && !opts.connected) {
        return {
            ok: false, status: 409, code: 'CONNECTOR_ONLINE',
            message: 'That connector is connected right now. Stop it first, or remove it with connected=true: its connection then closes and its agents\' keys end at once.',
        };
    }

    const out = await endComputer(deps, caller, row, opts);
    if (!out.ok) return out;
    await recordAgentAct(deps, caller, {
        act: 'computer_removed', what: [row.name ?? row.id, ...out.data.keys_ended].join(', '), link: '/v1/home?computers=1', subject: row.id,
    }).catch(err => logger.warn('removeComputer: the line in the account history was not written', { owner: caller.owner, id: row.id, error: String(err) }));
    return out;
}

/**
 * End the credentials of everything on the connector `row` of the account, and take its row away (or keep it,
 * see `keepConnector`). The caller has decided that this may be done.
 */
export async function endComputer(
    deps: { config: AimeatConfig; storage: Storage }, caller: Ender, row: ConnectorView, opts: EndOptions,
): Promise<ComputerRemoveResult> {
    const { storage } = deps;
    const data: ComputerRemoved = { forgotten: true, keys_ended: [], waiting_for_computer: [], owner_moves: [], sign_in_again: [], not_ended: [], made_there: [] };
    const toWait: Array<{ gaii: string; key: string }> = [];
    const seen = new Set<string>();
    // The names whose key was another one by the time it was to end.
    const uncut = new Set<string>();
    // Whether an agent of `signed_in_before` has been asked to end: the row names it by its key, so a repeated call would not find it.
    let beforeBegun = false;

    for (let round = 0, now: ConnectorView | null = row; now; round++) {
        const fresh = (n: string) => !seen.has(n);
        const names = { anchors: now.anchors.filter(fresh), agents: now.agents.filter(fresh), before: [] as string[] };
        if (!names.anchors.length && !names.agents.length) {
            // Still on this computer, so the other key is on it too: it has to end before the row goes. The owner sends
            // the call again, or, when that call would miss an agent that already ended, the other key ends now.
            const stuck = [...now.anchors, ...now.agents, ...now.signed_in_before].filter(n => uncut.has(n));
            if (stuck.length && !beforeBegun) return overtaken;
            for (const n of stuck) { seen.delete(n); uncut.delete(n); }
            names.anchors = now.anchors.filter(fresh);
            names.agents = now.agents.filter(fresh);
            names.before = now.signed_in_before.filter(fresh);
            if (!names.anchors.length && !names.agents.length && !names.before.length) break;
            beforeBegun = true;
        }
        // Something keeps signing in on it. The row stays, so the owner sees the computer and can try again.
        if (round === MAX_ROUNDS) return { ok: false, status: 409, code: 'CONNECTOR_BUSY', message: 'Agents went on arriving on that computer while it was removed. Their keys ended until now. Try again, or stop your agents first.' };
        for (const n of [...names.anchors, ...names.agents, ...names.before]) seen.add(n);
        const refused = await endOn(deps, caller, names, opts, { data, toWait, uncut });
        if (refused) return refused;
        now = (await listConnectors(deps, caller.owner)).find(c => c.id === row.id) ?? null;
    }

    for (const { gaii, key } of toWait) {
        const moved = parseGAII(gaii)?.agent;
        // Ordered before it waits: a waiting agent with no order goes to whichever connector connects first.
        if (opts.keepConnector && moved) await setWanted(deps, caller.owner, moved, row.id);
        if (await putToWait(storage, gaii, key, opts.approvedByPat)) continue;
        if (opts.keepConnector && moved) await clearWanted(deps, caller.owner, moved);
        data.waiting_for_computer = data.waiting_for_computer.filter(n => n !== moved);
    }
    data.made_there = await madeThere(deps, caller.owner, row.id, seen, [...data.keys_ended, ...data.not_ended]);
    // Agents that waited for this connector: the owner's removal sends them to the next one, an agent's does not.
    if (!opts.inPerson) data.owner_moves.push(...row.waiting);
    if (opts.keepConnector) await resetConnector(deps, caller.owner, row.id, opts.still ?? (async () => true));
    else await forgetConnector(deps, caller.owner, row.id, { keepOrders: !opts.inPerson });
    logger.info('Connector removed and its agents\' credentials ended', {
        event: opts.keepConnector ? 'connector.rekeyed' : 'connector.removed', owner: caller.owner, id: row.id, by: caller.principal, connected: row.online, keys_ended: data.keys_ended.length,
    });
    emitChange('agents');
    return { ok: true, data };
}

/**
 * The agents that the agents of this computer made, and the ones those made, whose keys this removal did not
 * end. The answer to a new agent's sign-in goes to whoever asked for it, so such a key may be on this computer
 * although no connection ever showed it here. An agent on another computer's row is not among them.
 */
async function madeThere(
    deps: { config: AimeatConfig; storage: Storage }, owner: string, id: string, makers: ReadonlySet<string>, told: readonly string[],
): Promise<string[]> {
    const elsewhere = new Set((await listConnectors(deps, owner)).filter(c => c.id !== id).flatMap(c => [...c.agents, ...c.anchors]));
    const left = (await loadOwnerAgents(deps.storage, owner)).filter(a => a.publicKey && !elsewhere.has(a.name) && !told.includes(a.name));
    const from = new Set([...makers].map(n => buildGAII(n, owner, deps.config.nodeId)));
    const out = new Set<string>();
    for (let before = -1; before !== out.size;) {
        before = out.size;
        for (const a of left) if (a.registeredBy && from.has(a.registeredBy)) { out.add(a.name); from.add(a.gaii); }
    }
    return [...out].filter(n => !makers.has(n)).sort();
}

/** What the removal gathers as it goes. */
interface Ended { data: ComputerRemoved; toWait: Array<{ gaii: string; key: string }>; uncut: Set<string> }

/** End the credentials of these anchors and agents, and note in `data` what each does next. Answers a refusal that stops the removal. */
async function endOn(
    deps: { config: AimeatConfig; storage: Storage }, caller: Ender, names: { anchors: string[]; agents: string[]; before: string[] },
    opts: EndOptions, { data, toWait, uncut }: Ended,
): Promise<Extract<ComputerRemoveResult, { ok: false }> | null> {
    const { config, storage } = deps;
    const byName = new Map((await loadOwnerAgents(storage, caller.owner)).map(a => [a.name, a]));
    const still = opts.still ?? (async () => true);
    for (const name of names.anchors) {
        const anchor = byName.get(name);
        if (!anchor) continue;
        if (!(await still())) return overtaken;
        if (opts.inPerson) {
            const out = await removeAgent(
                { storage, config, closeMcpSessions: (gaii) => { nodeContext().mcpSessions?.closeForGaii(gaii); return 0; } },
                { owner: caller.owner, principal: caller.principal, ownerInPerson: true }, name);
            // Already gone is what this wanted; any other refusal stops the removal with the row in place.
            if (!out.ok && out.status !== 404) return out;
        } else {
            if (await cutAgent(storage, anchor, 'moved') === null) { uncut.add(name); continue; }
        }
        data.keys_ended.push(name);
    }
    for (const name of [...names.agents, ...names.before]) {
        const agent = byName.get(name);
        if (!agent) continue;
        if (await serviceKeyRefusal(storage, config, agent.gaii, 'ending it')) { data.not_ended.push(name); continue; }
        const card = agent.identityVersion === 2;
        const approved = !agent.approvedByPat || await patStillLive(storage, agent.approvedByPat);
        if (!(await still())) return overtaken;
        const key = await cutAgent(storage, agent, names.before.includes(name) ? 'rekeyed' : 'moved');
        if (key === null) { uncut.add(name); continue; }
        const waits = card && opts.inPerson && approved;
        if (waits) toWait.push({ gaii: agent.gaii, key });
        data.keys_ended.push(name);
        (!card ? data.sign_in_again : waits ? data.waiting_for_computer : data.owner_moves).push(name);
    }
    return null;
}
