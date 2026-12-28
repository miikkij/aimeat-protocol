/**
 * @file src/services/scope-keep/words-had.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which permission words an account's history says a principal was given, so a once-only step
 *   gives none of them a second time: a word that was given and is not on the list now was taken away since,
 *   by the owner (Jouni, 2026-12-28).
 *
 *   THE HISTORY is the account's events, the live window and the archive. Two kinds say who got which words:
 *     `agent_permissions_added`  another agent of the owner added them (services/agent/scope-add.ts): the
 *                                line names the agent and the words;
 *     `scope_words_kept`         an earlier start gave them: the line names the step's record, which holds
 *                                the words of each principal. A line about AI functions names no principal.
 *   A line from before the principal was made is about an earlier one of the same name.
 *
 *   WHAT IT DOES NOT TELL. No event is written when an owner takes a word away, or for the words an agent
 *   got at its approval. A word that was given only there and removed later is not known here.
 * @structure WordsHad · wordsHadBefore(storage, nodeId, ownerGhii)
 * @usage
 *   const had = await wordsHadBefore(storage, 'node', 'alice@node');
 *   had('claude#alice@node', agent.createdAt);   // ['memory:write']
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 86, G-3).
 */
import type { Storage } from '../../storage/interface.js';
import type { AccountEventKind, AccountEventRecord } from '../../storage/types/account-events.js';
import { madeBefore } from '../once-only-step.js';

/** The words the history gives a principal that was made at `createdAt`. */
export type WordsHad = (principal: string, createdAt: string | undefined) => string[];

const PAGE = 500;

async function eventsOf(storage: Storage, ownerGhii: string, kind: AccountEventKind): Promise<AccountEventRecord[]> {
    const out: AccountEventRecord[] = [];
    for (const read of [storage.listAccountEvents.bind(storage), storage.listAccountEventArchive.bind(storage)]) {
        for (let offset = 0; ; offset += PAGE) {
            const rows = await read({ ownerGhii, kind, limit: PAGE, offset });
            out.push(...rows);
            if (rows.length < PAGE) break;
        }
    }
    return out;
}

/** The words each principal got in the step whose record this is: its lists of `{ id, words }`. */
function wordsByPrincipal(record: unknown): Map<string, string[]> {
    const out = new Map<string, string[]>();
    if (!record || typeof record !== 'object') return out;
    for (const list of Object.values(record)) {
        if (!Array.isArray(list)) continue;
        for (const one of list as Array<{ id?: unknown; words?: unknown } | null>) {
            if (typeof one?.id !== 'string' || !Array.isArray(one.words)) continue;
            out.set(one.id, [...(out.get(one.id) ?? []), ...one.words.filter((w): w is string => typeof w === 'string')]);
        }
    }
    return out;
}

/** Read the history of one account once; the answer is asked per principal. */
export async function wordsHadBefore(storage: Storage, nodeId: string, ownerGhii: string): Promise<WordsHad> {
    const given: Array<{ at: string; words: ReadonlyMap<string, string[]> }> = [];
    for (const e of await eventsOf(storage, ownerGhii, 'agent_permissions_added')) {
        given.push({ at: e.at, words: new Map([[e.subject, (e.data.words ?? '').split(',').map(w => w.trim()).filter(Boolean)]]) });
    }
    const steps = new Map<string, Map<string, string[]>>();
    for (const e of await eventsOf(storage, ownerGhii, 'scope_words_kept')) {
        if (!e.subject || e.data.what === 'function') continue;
        const words = steps.get(e.subject) ?? wordsByPrincipal((await storage.getMemory(`system@${nodeId}`, e.subject))?.value);
        steps.set(e.subject, words);
        given.push({ at: e.at, words });
    }
    return (principal, createdAt) => [...new Set(given.filter(g => madeBefore(createdAt, Date.parse(g.at) + 1)).flatMap(g => g.words.get(principal) ?? []))];
}
