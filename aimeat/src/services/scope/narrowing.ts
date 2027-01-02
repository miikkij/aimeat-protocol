/**
 * @file src/services/scope/narrowing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The narrowing of an agent holding `*` to the permissions it used (ruling C, Jouni
 *   2026-10-02): one implementation behind POST /v1/agents/:name/scope-narrowing and
 *   aimeat_agent_scope_narrow, which the owner or their AI calls. The node never calls it by itself
 *   (Jouni 2026-10-28; from 2026-10-18 to then it did). The record it reads is services/scope/use.ts;
 *   it lives apart from the recorder because the recorder is imported by the auth middleware, and the
 *   announcements here reach the connector, which reaches the middleware back (an import cycle).
 *
 *   ONE NARROWING AT A TIME PER AGENT. The owner's press and their AI's call can arrive together.
 *   Each call waits for the one before it and then reads the agent as it is now, so the
 *   second finds no `*` and answers NOT_WILDCARD instead of writing the list again. The queue is per
 *   process, which is how a node runs.
 * @structure NarrowOutcome · narrowAgent()
 * @usage const out = await narrowAgent(storage, `${owner}@${nodeId}`, agent);
 * @version-history
 *   2027-01-02 — The narrowed agent leaves the use record as it is stored then (changeScopeUse): a word another
 *     agent's use had added since the read was written over.
 *   2026-12-15 — The narrowed list is written only over the list that was read (changeScopeList), so
 *     an owner's edit of the agent's permissions landing between the read and the write is read again
 *     and kept; the narrowing had written its list over it and given back a word the owner removed
 *     (security review). An owner's edit that took `*` away meanwhile answers NOT_WILDCARD.
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   v1.1.1 — 2026-10-28 — Only the owner's press or their AI's call narrows: the node's own narrowing
 *     (services/scope-auto-narrow.ts) is removed.
 *   v1.1.0 — 2026-10-18 — One narrowing at a time per agent, on the agent as it is when its turn
 *     comes: the node narrows by itself now, and a second caller must see the first one's result.
 *   v1.0.0 — 2026-10-02 — Extracted from services/scope-use.ts before its first commit.
 */
import type { Storage, AgentRecord } from '../../storage/interface.js';
import { changeScopeUse, flushScopeUse, readScopeUse, wildcardStatus, type WildcardStatus } from './use.js';
import { changeScopeList } from './list-swap.js';
import { emitChange } from '../event-bus.js';
import { emitToolListChanged } from '../resource-events.js';
import { nodeContext } from '../node/context.js';

export type NarrowOutcome =
    | { ok: true; agent: AgentRecord; status: WildcardStatus }
    | { ok: false; code: 'NOT_FOUND' | 'NOT_WILDCARD' | 'NOTHING_RECORDED'; message: string };

/** agent GAII → the narrowing in progress for it, so the next caller waits for it. */
const queue = new Map<string, Promise<NarrowOutcome>>();

/**
 * Replace the agent's `*` with the permissions it used. Allowed before the record is OBSERVE_DAYS
 * old (the owner may narrow whenever they like), never with nothing on record, because an empty list
 * would leave the agent unable to do anything. The agent's open MCP sessions and its connector are
 * told, as every permission change tells them. `agent` names which agent; its permissions are read
 * again when its turn comes.
 */
export async function narrowAgent(storage: Storage, ownerGhii: string, agent: Pick<AgentRecord, 'gaii'> | null): Promise<NarrowOutcome> {
    if (!agent) return { ok: false, code: 'NOT_FOUND', message: 'Agent not found' };
    const gaii = agent.gaii;
    const before = queue.get(gaii);
    // Wait for the one before to settle, whatever its outcome: a failure there was its own caller's answer.
    const run = Promise.allSettled([before]).then(() => narrowNow(storage, ownerGhii, gaii));
    queue.set(gaii, run);
    try {
        return await run;
    } finally {
        if (queue.get(gaii) === run) queue.delete(gaii);
    }
}

async function narrowNow(storage: Storage, ownerGhii: string, gaii: string): Promise<NarrowOutcome> {
    const agent = await storage.getAgent(gaii);
    if (!agent) return { ok: false, code: 'NOT_FOUND', message: 'Agent not found' };
    // What the agent did a moment ago counts: the buffer is written before it is read.
    await flushScopeUse(storage);
    const use = (await readScopeUse(storage, ownerGhii)).agents[agent.name];
    const notWildcard = { ok: false, code: 'NOT_WILDCARD', message: `${agent.name} does not hold "*", so there is nothing to narrow.` } as const;
    let status = wildcardStatus(agent, use);
    if (!status.holds) return notWildcard;
    if (status.used.length === 0) {
        return { ok: false, code: 'NOTHING_RECORDED', message: `Nothing ${agent.name} used is on record yet, so a narrowing would leave it unable to do anything. Let it run, then try again.` };
    }
    // Written only over the list that was read (changeScopeList): an owner's edit of the same agent's
    // permissions that lands meanwhile is read again and the proposal worked out from it, so the
    // narrowing never gives back a word the owner just took away.
    const written = await changeScopeList(storage, { kind: 'agent', id: agent.gaii }, agent.defaultScopes, (held) => {
        status = wildcardStatus({ defaultScopes: [...held] }, use);
        return status.holds ? status.proposal : null;
    });
    if (!written) return (await storage.getAgent(gaii)) ? notWildcard : { ok: false, code: 'NOT_FOUND', message: 'Agent not found' };
    const updated = await storage.getAgent(gaii);
    if (!updated) return { ok: false, code: 'NOT_FOUND', message: 'Agent not found' };
    // On the record as it is now: what another agent used since the read above stays.
    await changeScopeUse(storage, ownerGhii, (now) => {
        if (!now.agents[agent.name]) return false;
        delete now.agents[agent.name];
        return true;
    });
    emitToolListChanged(updated.gaii);
    nodeContext().tunnel?.notifyScopesChanged(updated.gaii);
    emitChange('agents');
    return { ok: true, agent: updated, status };
}
