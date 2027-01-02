/**
 * @file src/services/scope/use.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which permissions an agent holding `*` actually uses, and the narrowing built from it.
 *
 *   WHY. An agent holding `*` keeps it: the owner gave it (Jouni, 2026-10-28). The record is what
 *   lets the owner narrow it knowing what it would lose: the agent's card shows what it used and
 *   offers that narrowing with one press, and only the owner, in person or through their AI, applies
 *   it (services/scope/narrowing.ts). Twice before it was more: ruling C (2026-10-02) put a ready `*`
 *   on the task-start floor, which held 14 scheduled agents on aimeat.io at once, and from 2026-10-18
 *   the node narrowed a ready `*` agent by itself. On 2026-10-28 that narrowed the owner's own
 *   interactive agent past provenance:write, which it used and this record had not seen, and it was
 *   refused three minutes later. The node recorded no such history before this file: the usage
 *   stream keeps MCP tool calls by name and no REST call at all, and the fleet crews reach the node
 *   through REST. So the record starts the day this shipped.
 *
 *   HOW IT IS FED. requireScope (auth/middleware.ts) notes the words it admitted a `*` agent for, the
 *   MCP tool wrapper (mcp/tool-usage-wrap.ts) notes the word each tool needs, and the provenance
 *   check notes provenance:write when it admits a declaration (services/ai-provenance/provenance.ts). All are
 *   synchronous and buffered, as the usage stream is: a call never waits on this, and a write never
 *   fails a call. Another word checked inline rather than through requireScope is not seen, which
 *   is why the card says that a narrowed agent may later ask for a word, and why that request
 *   carries both Allow and Don't allow (services/permission/permission-ask-notice.ts).
 *
 *   ONE RECORD PER OWNER, `scope-use.agents`: the agents and, per word, when it was last used. A
 *   collection read as a unit, a few dozen words per agent at most. Service-owned
 *   (utils/reserved-keys.ts): no memory route writes, restores or deletes it, so no agent can forge
 *   its own history.
 * @structure SCOPE_USE_KEY · OBSERVE_DAYS · noteScopeUse() · flushScopeUse() · initScopeUse() ·
 *   shutdownScopeUse() · holdScopeUseForErasure() · readScopeUse() · changeScopeUse() · writeScopeUse() · wildcardStatus()
 *   (the narrowing itself is services/scope/narrowing.ts: this file is imported by the auth
 *   middleware and must not reach the connector, which reaches the middleware back)
 * @usage
 *   noteScopeUse(req.auth.sub, ['memory:read']);
 *   const status = wildcardStatus(agent, (await readScopeUse(storage, ownerGhii)).agents[agent.name]);
 * @version-history
 *   v1.3.2 — 2027-01-02 — changeScopeUse: the record is written on the version that was read, so the flush of
 *     another process, or a narrowing at the same moment, no longer drops a noted word.
 *   v1.3.1 — 2026-12-22 — readScopeUse answers a map without a prototype: an agent called `constructor`
 *     stopped the write for every agent of that round (security review portion 43).
 *   v1.3.0 — 2026-11-14 — holdScopeUseForErasure: before the erasure cascade, the account's noted words
 *     are dropped and a write in progress answers, and no word of the account is noted until it ends.
 *     A write that had read the agent before the cascade stored the record after it (register finding
 *     f-2026-11-13-write-buffers-and-erasure).
 *   v1.2.0 — 2026-10-28 — A ready record only offers the narrowing; the node never applies it (Jouni
 *     2026-10-28). provenance:write is noted when the provenance check admits a declaration.
 *   v1.1.0 — 2026-10-18 — A ready record no longer holds the agent's tasks: the next start decision
 *     narrows the agent (services/scope-auto-narrow.ts startFactsOf, which replaces withWildcardFacts).
 *   v1.0.0 — 2026-10-02 — Initial.
 */
import type { Storage, AgentRecord } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { isOutsideWildcard } from '../../utils/scope-coverage.js';
import { logger } from '../../utils/logger.js';
import { ErasureHolds, type ErasedAccount } from '../erasure/holds.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';

export const SCOPE_USE_KEY = 'scope-use.agents';
/** How long the record must run before its narrowing is worth offering: two weeks catches a weekly job twice. */
export const OBSERVE_DAYS = 14;
const FLUSH_INTERVAL_MS = 60_000;
/** A word already on record is rewritten only when its last use is older than this. */
const REFRESH_MS = 6 * 3600_000;
const DAY_MS = 24 * 3600_000;

export interface AgentScopeUse { since: string; words: Record<string, string> }
export interface ScopeUseRecord { agents: Record<string, AgentScopeUse> }

let storageRef: Storage | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let inFlight: Promise<void> | null = null;
/** ownerGhii → agent name → words noted since the last flush. */
let pending = new Map<string, Map<string, Set<string>>>();
/** The accounts whose erasure runs now: their agents' words are not noted (holdScopeUseForErasure). */
const erasing = new ErasureHolds();

/**
 * Note that `principal` (an agent's GAII) used `words`. Synchronous, never throws, never waits.
 * Whether the agent holds `*` is decided at flush, from its record, so a caller need not know.
 */
export function noteScopeUse(principal: string, words: readonly string[]): void {
    const hash = principal.indexOf('#');
    if (hash <= 0) return;
    // An agent of an account being erased: the cascade deletes the record, so it is not started again.
    if (erasing.covers(principal)) return;
    const name = principal.slice(0, hash);
    const owner = ownerGhiiOf(principal);
    let agents = pending.get(owner);
    if (!agents) { agents = new Map(); pending.set(owner, agents); }
    let set = agents.get(name);
    if (!set) { set = new Set(); agents.set(name, set); }
    for (const w of words) if (w && w !== '*') set.add(w);
}

export async function readScopeUse(storage: Storage, ownerGhii: string): Promise<ScopeUseRecord> {
    return parseScopeUse((await storage.getMemory(ownerGhii, SCOPE_USE_KEY))?.value);
}

function parseScopeUse(value: unknown): ScopeUseRecord {
    const v = value as ScopeUseRecord | undefined;
    // No prototype: an agent may be called `constructor`, and it has no record until one is written.
    const agents: ScopeUseRecord['agents'] = Object.create(null);
    if (v && typeof v === 'object' && v.agents && typeof v.agents === 'object') Object.assign(agents, v.agents);
    return { agents };
}

/**
 * Change the record on the version that was read. `change` gets the stored record, changes it in place
 * and answers whether it did; it runs again on a fresh read when another writer was first, so every
 * agent's words stay. The flush of each process and the narrowing write this one record.
 */
export async function changeScopeUse(
    storage: Storage, ownerGhii: string, change: (record: ScopeUseRecord) => boolean | Promise<boolean>,
): Promise<void> {
    await updateRecord(storage, ownerGhii, SCOPE_USE_KEY, parseScopeUse,
        async record => (await change(record)) ? record : UNCHANGED, { tag: 'scope-use' });
}

/** Store a whole record, whatever was there. A change of a stored one is changeScopeUse. */
export async function writeScopeUse(storage: Storage, ownerGhii: string, record: ScopeUseRecord): Promise<void> {
    const now = new Date().toISOString();
    await storage.setMemory({
        key: SCOPE_USE_KEY, ownerGaii: ownerGhii, value: record, visibility: 'private',
        tags: ['scope-use'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
}

/**
 * Write what was noted. Only agents whose record holds `*` are kept; a write happens only on news.
 * A caller that arrives while a write runs waits for it and then writes what came in since, so a
 * reader that flushes first never misses a call caught in the middle.
 */
export async function flushScopeUse(storage: Storage | null = storageRef): Promise<void> {
    while (inFlight) await inFlight;
    if (!storage || pending.size === 0) return;
    const batch = pending;
    pending = new Map();
    inFlight = writeBatch(storage, batch);
    try { await inFlight; } finally { inFlight = null; }
}

async function writeBatch(storage: Storage, batch: Map<string, Map<string, Set<string>>>): Promise<void> {
    try {
        for (const [owner, agents] of batch) {
            const now = new Date();
            await changeScopeUse(storage, owner, async (record) => {
                let changed = false;
                for (const [name, words] of agents) {
                    // Read here, so a second try finds an agent that was narrowed or removed meanwhile.
                    const agent = await storage.getAgent(`${name}#${owner}`);
                    if (!agent || !(agent.defaultScopes ?? []).includes('*')) continue;
                    const use = record.agents[name] ?? (changed = true, record.agents[name] = { since: now.toISOString(), words: {} });
                    for (const w of words) {
                        const last = use.words[w];
                        if (!last || now.getTime() - Date.parse(last) > REFRESH_MS) { use.words[w] = now.toISOString(); changed = true; }
                    }
                }
                return changed;
            });
        }
    } catch (err) {
        logger.warn('scope-use: the record could not be written; this batch is lost', { error: String(err) });
    }
}

export function initScopeUse(storage: Storage): void {
    storageRef = storage;
    if (timer) return;
    timer = setInterval(() => { void flushScopeUse(); }, FLUSH_INTERVAL_MS);
    timer.unref?.();
}

export async function shutdownScopeUse(): Promise<void> {
    if (timer) { clearInterval(timer); timer = null; }
    await flushScopeUse();
}

/**
 * An account erasure (services/owner/erasure.ts), before its cascade: no word of the account's agents
 * is noted from now on, a write in progress answers first so the cascade deletes what it stored, and
 * the account's noted words are dropped. A waiting batch alone did no harm, because the write reads
 * the agent first and the cascade removes it; a write that had read the agent before the cascade
 * stored the record after it. The returned function ends the hold, after the cascade.
 */
export async function holdScopeUseForErasure(account: ErasedAccount): Promise<() => void> {
    const release = erasing.hold(account);
    // A write never rejects: writeBatch catches and logs its own failure.
    while (inFlight) await inFlight;
    for (const owner of [...pending.keys()]) {
        if (ErasureHolds.isOf(owner, account)) pending.delete(owner);
    }
    return release;
}

export interface WildcardStatus {
    /** The agent's record holds `*`. */
    holds: boolean;
    /** When the record of this agent started; null when nothing is on record. */
    since: string | null;
    daysObserved: number;
    /** Days until the record covers OBSERVE_DAYS; 0 once ready. */
    daysLeft: number;
    /**
     * The record is OBSERVE_DAYS old and names a permission: the card offers the narrowing to
     * `proposal` as one that covers two weeks of use. The owner may narrow earlier, and only the owner.
     */
    ready: boolean;
    /** The permissions it used, newest knowledge first. */
    used: string[];
    /**
     * What the narrowing gives the agent instead of `*`: the words it used (never one outside every
     * wildcard, which `*` never gave), plus every other word its record already names.
     */
    proposal: string[];
}

export function wildcardStatus(
    agent: Pick<AgentRecord, 'defaultScopes'>, use: AgentScopeUse | undefined, now = Date.now(),
): WildcardStatus {
    const held = agent.defaultScopes ?? [];
    const holds = held.includes('*');
    const used = Object.keys(use?.words ?? {}).sort();
    const daysObserved = use ? Math.floor((now - Date.parse(use.since)) / DAY_MS) : 0;
    const daysLeft = Math.max(0, OBSERVE_DAYS - daysObserved);
    const proposal = [...new Set([...held.filter(s => s !== '*'), ...used.filter(w => !isOutsideWildcard(w))])].sort();
    return {
        holds, since: use?.since ?? null, daysObserved, daysLeft: use ? daysLeft : OBSERVE_DAYS,
        ready: holds && !!use && daysLeft === 0 && used.length > 0, used, proposal,
    };
}

