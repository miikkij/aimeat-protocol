/**
 * @file src/services/agent/lifecycle-events.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The life of an agent as security events of the kind `agent`
 *   (services/siem/siem-export.ts): created, approved, permissions_changed, stopped, started,
 *   deleted. An organisation's security team reads them in its own monitoring beside the events of
 *   its other systems.
 *
 *   WHERE THE EVENTS COME FROM. An agent record is written by more than thirty code paths (device
 *   authorization, proposals, the basic agents, the chat agent, the scope editor, narrowing, the
 *   place default, stop and start, removal, account erasure, restore). They all end in six storage
 *   methods, so the events are read there: watchAgentLifecycle() wraps createAgent, updateAgent,
 *   setAgentScopesIf, updateAgentProfileIf, startAgentStoppedBy, deleteAgent and deleteOwner on the storage the node
 *   serves with, compares the record before and after, and emits what changed. A code path added later is covered without a
 *   line of its own. `approved` is the one event the record cannot show, because an approval is a
 *   decision and not a field: the two code paths that take that decision call agentApproved().
 *
 *   WHAT AN EVENT CARRIES. Names and codes: the agent's identifier, its account, who did it (the
 *   caller of the request, when there is one), the permission words, the mode and the AI tool's
 *   name. Never the description, a key, a webhook address or anything the agent stored. A list of
 *   permission words is cut at 40 words and its full length is given beside it.
 *
 *   NEVER IN THE WAY. An event is built after the write succeeded and inside its own try: a failure
 *   here is logged and the write's answer goes back unchanged.
 * @structure AgentLifecycleEvent · watchAgentLifecycle(storage) · agentApproved() ·
 *   agentEventsStatus() · agentEventSample(nodeId)
 * @usage
 *   watchAgentLifecycle(storage);                       // once, at boot (server-bootstrap/process-buffers.ts)
 *   agentApproved(gaii, approvedBy, grantedScopes);     // where an approval is decided
 * @version-history
 *   v1.0.5 — 2026-12-23 — An agent that works again when the stop step on it ends gives `started`
 *     (change-prover, security review portion 49).
 *   2026-12-22 — The watched deleteAgent passes `madeAt` on (security review portion 31, round 10).
 *   2026-12-22 — updateAgentProfileIf is watched too: a confirmed proposal writes the scopes with it.
 *   v1.0.4 — 2026-12-17 — The last line and the sample are in the export's chosen format (security.siem_format).
 *   v1.0.0 — 2026-12-05 — Initial (wish-agentit-n-kyviin-tunnistuspalveluun-ja-siemiin).
 *   v1.0.3 — 2026-12-07 — agentEventSample builds its invented account from a variable, so the scan
 *     for owner names the server writes under does not count a sample line.
 *   v1.0.2 — 2026-12-06 — An erased account's agents are read through loadOwnerAgents; the anonymous
 *     caller is told by localAccountOf, so another node's account of that name is not taken for it.
 *   v1.0.1 — 2026-12-06 — A storage without one of the five methods boots: only the methods present are wrapped.
 */
import type { Storage } from '../../storage/interface.js';
import type { AgentRecord } from '../../storage/types/identity.js';
import { siemEmit, siemFormatNow, syslogLine } from '../siem/siem-export.js';
import { requestContext } from '../../utils/request-context.js';
import { ownerGhiiOf, parseGaiiLoose, localAccountOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';

export type AgentLifecycleEvent = 'created' | 'approved' | 'permissions_changed' | 'stopped' | 'started' | 'deleted';

/** The events in the order a page or a description lists them. */
export const AGENT_LIFECYCLE_EVENTS: readonly AgentLifecycleEvent[] = ['created', 'approved', 'permissions_changed', 'stopped', 'started', 'deleted'];

/** The most permission words one event names; the count beside the list is the full length. */
const WORDS_MAX = 40;

/** Marks a storage whose agent writes are already watched. */
const WATCHED = Symbol.for('aimeat.agentLifecycle.watched');

// A second process answers "when did the last one go out" from its own sends.
// process-local: each process remembers the last agent event it sent itself.
let last: { at: string; event: AgentLifecycleEvent; line: string } | null = null;
// process-local: a count of this process's own sends since it started.
let sent = 0;

const words = (list: readonly string[] | undefined): string => (list ?? []).slice(0, WORDS_MAX).join(',');

/**
 * A name as a full identifier. An owner session and an approval by the account holder carry the bare
 * account name; the event names the account on the agent's node.
 */
function fullName(name: string, agentGaii: string): string {
    if (name.includes('@')) return name;
    const node = parseGaiiLoose(agentGaii).node;
    return node ? `${name}@${node}` : name;
}

/** The caller of the request this code runs for, as a full identifier, or undefined outside a request. */
function actorOf(agentGaii: string): string | undefined {
    const caller = requestContext.getStore()?.gaii;
    if (!caller) return undefined;
    // A request with no credential of its own runs as the node's shared anonymous principal (the
    // approval route reads the account holder's token from the body). That is nobody, so the event
    // names no actor; `approved_by` and `registered_by` say who decided. `anonymous` is a reserved
    // account name (utils/gaii.ts RESERVED_NAMES), so no person's agent matches.
    if (localAccountOf(caller) === 'anonymous') return undefined;
    return fullName(caller, agentGaii);
}

/** Send one event of the kind `agent`. Never throws. */
function emit(event: AgentLifecycleEvent, gaii: string, facts: Record<string, unknown> = {}): void {
    try {
        const actor = actorOf(gaii);
        const out = siemEmit('agent', { event, agent: gaii, account: ownerGhiiOf(gaii), ...(actor ? { actor } : {}), ...facts });
        if (out) { last = { at: out.at, event, line: syslogLine(out, undefined, siemFormatNow()) }; sent++; }
    } catch (err) {
        logger.warn('agent-lifecycle: an event could not be built', { event, gaii, error: String(err) });
    }
}

/** What a new agent's event says beside its name: the permission words and the codes it was made with. */
function createdFacts(agent: AgentRecord): Record<string, unknown> {
    const scopes = agent.defaultScopes ?? [];
    return {
        scopes: words(scopes), scopes_count: scopes.length,
        ...(agent.mode ? { mode: agent.mode } : {}),
        ...(agent.runMode ? { run_mode: agent.runMode } : {}),
        ...(agent.platform ? { platform: agent.platform } : {}),
        ...(agent.registeredBy ? { registered_by: fullName(agent.registeredBy, agent.gaii) } : {}),
    };
}

/** Emit what differs between two states of one agent: its permission words, and stopped or started. */
function emitDifference(before: AgentRecord, after: AgentRecord): void {
    const held = before.defaultScopes ?? [];
    const now = after.defaultScopes ?? [];
    emitScopeChange(after.gaii, held, now);
    const wasStopped = !!before.stoppedAt;
    const isStopped = !!after.stoppedAt;
    if (!wasStopped && isStopped) emit('stopped', after.gaii, after.stoppedBy ? { stopped_by: fullName(after.stoppedBy, after.gaii) } : {});
    if (wasStopped && !isStopped) emit('started', after.gaii);
}

function emitScopeChange(gaii: string, held: readonly string[], now: readonly string[]): void {
    const added = now.filter(s => !held.includes(s));
    const removed = held.filter(s => !now.includes(s));
    if (!added.length && !removed.length) return;
    emit('permissions_changed', gaii, {
        ...(added.length ? { added: words(added) } : {}),
        ...(removed.length ? { removed: words(removed) } : {}),
        scopes_count: now.length,
    });
}

type AnyFn = (...args: never[]) => unknown;

/**
 * Wrap the storage methods every agent write ends in, on the instance the node serves with. Called
 * once at boot; a second call changes nothing. Each wrapper calls the method it replaced with the
 * same `this` and arguments and returns its answer; the read before an update happens only when the
 * update names the permission words or the stop fields, so the frequent last-seen write costs nothing.
 */
export function watchAgentLifecycle(storage: Storage): void {
    const target = storage as unknown as Record<string | symbol, unknown>;
    if (target[WATCHED]) return;
    target[WATCHED] = true;
    // A storage without one of the methods (a reduced store a test or a tool boots with) keeps
    // working: that method is left as it is and only the methods present are watched.
    const original = <K extends keyof Storage>(name: K): Storage[K] | null => {
        const fn = target[name as string];
        return typeof fn === 'function' ? (fn as AnyFn).bind(storage) as Storage[K] : null;
    };
    const readAgent = async (gaii: string): Promise<AgentRecord | null> => {
        try { return await storage.getAgent(gaii); } catch (err) {
            logger.warn('agent-lifecycle: the agent could not be read before a write', { gaii, error: String(err) });
            return null;
        }
    };

    const createAgent = original('createAgent');
    if (createAgent) target.createAgent = async (agent: AgentRecord): Promise<AgentRecord> => {
        const made = await createAgent(agent);
        emit('created', made.gaii, createdFacts(made));
        return made;
    };

    const updateAgent = original('updateAgent');
    if (updateAgent) target.updateAgent = async (gaii: string, updates: Partial<AgentRecord>, onlyIf?: { publicKey: string }): Promise<AgentRecord | null> => {
        const watched = 'defaultScopes' in updates || 'stoppedAt' in updates;
        const before = watched ? await readAgent(gaii) : null;
        const after = await updateAgent(gaii, updates, onlyIf);
        if (before && after) emitDifference(before, after);
        return after;
    };

    const setAgentScopesIf = original('setAgentScopesIf');
    if (setAgentScopesIf) target.setAgentScopesIf = async (gaii: string, expected: readonly string[], next: string[]): Promise<boolean> => {
        const written = await setAgentScopesIf(gaii, expected, next);
        if (written) emitScopeChange(gaii, expected, next);
        return written;
    };

    // Clears a stop only while the record names its stopper, so a true answer is a start.
    const startAgentStoppedBy = original('startAgentStoppedBy');
    if (startAgentStoppedBy) target.startAgentStoppedBy = async (gaii: string, stoppedBy: string): Promise<boolean> => {
        const started = await startAgentStoppedBy(gaii, stoppedBy);
        if (started) emit('started', gaii);
        return started;
    };

    const updateAgentProfileIf = original('updateAgentProfileIf');
    if (updateAgentProfileIf) target.updateAgentProfileIf = async (...args: Parameters<Storage['updateAgentProfileIf']>): Promise<boolean> => {
        const written = await updateAgentProfileIf(...args);
        const [gaii, expected, next] = args;
        if (written && next.defaultScopes) emitScopeChange(gaii, expected.defaultScopes ?? [], next.defaultScopes);
        return written;
    };

    const deleteAgent = original('deleteAgent');
    if (deleteAgent) target.deleteAgent = async (gaii: string, madeAt?: string): Promise<boolean> => {
        const deleted = await deleteAgent(gaii, madeAt);
        if (deleted) emit('deleted', gaii);
        return deleted;
    };

    // An erased account takes its agents with it in the storage cascade, which calls no agent method.
    const deleteOwner = original('deleteOwner');
    if (deleteOwner) target.deleteOwner = async (...args: Parameters<Storage['deleteOwner']>): ReturnType<Storage['deleteOwner']> => {
        let agents: AgentRecord[] = [];
        try { agents = await loadOwnerAgents(storage, args[0]); } catch (err) {
            logger.warn('agent-lifecycle: the agents of an account could not be read before its erasure', { error: String(err) });
        }
        const out = await deleteOwner(...args);
        for (const agent of agents) emit('deleted', agent.gaii, { reason: 'account_erased' });
        return out;
    };
}

/**
 * An approval was decided: a person approved the agent on the consent page, another agent of the
 * same account approved it, or the account holder approved a proposed agent. `approvedBy` is the
 * account name or the approving agent's identifier, as the device authorization records it.
 */
export function agentApproved(gaii: string, approvedBy: string, scopes: readonly string[]): void {
    emit('approved', gaii, { approved_by: fullName(approvedBy, gaii), scopes: words(scopes), scopes_count: scopes.length });
}

/** When this process last sent an agent event, which one, and how many it has sent since it started. */
export function agentEventsStatus(): { last_at: string | null; last_event: AgentLifecycleEvent | null; last_line: string | null; sent: number } {
    return { last_at: last?.at ?? null, last_event: last?.event ?? null, last_line: last?.line ?? null, sent };
}

/** One event line as it goes out, built by the exporter's own line builder from invented names. */
export function agentEventSample(nodeId: string): string {
    // An invented account in a sample line: nothing is stored under it. It is built from a variable
    // so it does not read as an owner name the server writes records under (synthetic-owner-names).
    const account = ['alice', nodeId].join('@');
    return syslogLine({
        kind: 'agent', at: new Date().toISOString(), node: nodeId,
        fields: {
            event: 'permissions_changed', agent: `research-helper#${account}`, account,
            actor: account, added: 'workspace:write', removed: 'memory:delete', scopes_count: 6,
        },
    }, 'node-host', siemFormatNow());
}
