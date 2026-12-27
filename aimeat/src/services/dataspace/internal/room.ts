/**
 * @file src/services/dataspace/internal/room.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a new negotiation or transfer gets a place among the ones one owner may have open
 *   (./store.ts processRoom counts them), and what the consumer reads when it does not.
 *
 *   THE SHARES. One participant holds AIMEAT_DATASPACE_MAX_PROCESSES_PER_PARTICIPANT. The ids of one
 *   did:web host that nobody chose hold that many together, because whoever holds a host makes any number
 *   of ids. All participants nobody chose hold MAX_NEWCOMER_PROCESSES together, so the rest of the room
 *   stays for the chosen ones: a participant the operator gave a token, one a trusted issuer vouches for,
 *   one the owner shared a package with, and one whose agreement the owner approved.
 *
 *   A REQUEST NOBODY ANSWERED. A request waits for the owner as long as there is room. When the share that
 *   is full holds requests nobody answered for UNANSWERED_AFTER_DAYS, the oldest of them end, with a
 *   termination message that says why, and the new one gets the place. Only as many end as the new one needs,
 *   and none when it gets no place with them; a participant nobody chose never ends the request of a chosen one.
 *
 *   TWO REQUESTS AT ONCE. The count and the write of one owner are one after the other, under a lock that holds
 *   between the processes of the node (openInRoom). When the lock stays taken, nothing is written and the
 *   consumer is asked to send the same request again (503 TRY_AGAIN).
 * @structure RoomAsker · isVouched · RoomRefusal · openInRoom
 * @usage const no = await openInRoom(deps, owner, { id, chosen }, 'negotiations', () => createNegotiation(…)); if (no) …;
 * @version-history
 *   2026-12-23 — The count and the write are under one lock for each owner; an unanswered request ends only for
 *     a request that gets its place, and never a chosen participant's for one nobody chose (security review
 *     portion 48, change-prover round 1).
 *   2026-12-23 — Initial: processRoomRefusal from ./settings.ts, the shares of a host and of the participants
 *     nobody chose, and unanswered requests end when their place is needed (security review portion 48,
 *     F-0fd76452ff, F-f083e8b6e5).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { takeLock } from '../../ephemeral-claims.js';
import { clearUnfinished } from './agreement.js';
import { MAX_LIVE_PROCESSES, MAX_NEWCOMER_PROCESSES, UNANSWERED_AFTER_DAYS, didWebHost, negotiationKey, locatePid, type NegotiationRecord } from '../../dataspace-record/contract.js';
import { later } from './callbacks.js';
import { maxProcessesPerParticipant } from '../settings.js';
import { agreeingNow, move, sendTermination } from './steps.js';
import { chosenParticipants, listNegotiations, listTransfers, processRoom, type RoomFull } from './store.js';
import type { Participant } from '../verifier.js';

type Deps = { storage: Storage; config: AimeatConfig };
type What = 'negotiations' | 'transfers';

/** Who asks for a place, and whether the owner, the operator or a trusted issuer chose it already. */
export interface RoomAsker { id: string; chosen: boolean }
/** Why there is no place, as the consumer reads it. */
export interface RoomRefusal { status: 400 | 503; code: string; reason: string }

/** The operator gave it a token, or a trusted issuer of a data space vouches for it. */
export const isVouched = (p: Participant): boolean => p.method === 'static' || !!p.dataspace;

/** The refusal as the consumer reads it: the code, and the reason with the setting the operator changes. */
function refusalOf(config: AimeatConfig, room: { full: RoomFull; live: number }, what: What): RoomRefusal {
    const limit = maxProcessesPerParticipant(config);
    const chosen = 'Participants the provider shared with or approved, and participants a trusted issuer of this server vouches for (AIMEAT_DATASPACE_TRUSTED_ISSUERS), do not count into it.';
    const no = (code: string, reason: string): RoomRefusal => ({ status: 400, code, reason });
    switch (room.full) {
        case 'provider': return no('PROVIDER_BUSY', `This provider holds the most open negotiations and transfers one account may hold at a time (${MAX_LIVE_PROCESSES}), so it takes no new ${what} now. Try again later: ended ones leave the count as they finish.`);
        case 'newcomers': return no('NEWCOMERS_BUSY', `Participants this provider has not approved hold ${room.live} open negotiations and transfers with it, the most they may hold together (${MAX_NEWCOMER_PROCESSES}), so it takes no new ${what} from you now. ${chosen} Try again later.`);
        case 'host': return no('HOST_BUSY', `The participants of your host hold ${room.live} open negotiations and transfers with this provider, the most one host may (AIMEAT_DATASPACE_MAX_PROCESSES_PER_PARTICIPANT is ${limit} on this server). ${chosen} Complete or terminate one first.`);
        case 'participant': return no('PARTICIPANT_BUSY', `You hold ${room.live} open negotiations and transfers with this provider, the most one participant may (AIMEAT_DATASPACE_MAX_PROCESSES_PER_PARTICIPANT is ${limit} on this server). `
            + 'The limit keeps room for the provider\'s other participants. Complete or terminate one first, or ask the operator of this server to raise '
            + '"Open negotiations and transfers per participant" in the admin settings, under Config.');
    }
}

const UNANSWERED_REASON = `The provider did not answer this request in ${UNANSWERED_AFTER_DAYS} days, and its place is needed. Send the request again if you still want the data.`;
const unanswered = (n: NegotiationRecord): boolean => n.state === 'REQUESTED' && !n.tck && !agreeingNow(n)
    && Date.parse(n.updatedAt) <= Date.now() - UNANSWERED_AFTER_DAYS * 86_400_000;
const keyOf = (n: NegotiationRecord): string => negotiationKey(locatePid(n.providerPid, 'cn')!.hex);

/**
 * What a new process of `asker` takes: nothing ends (`end` is empty) when there is room, the oldest unanswered
 * requests when it gets a place with their end, or the refusal. Writes nothing but the archive line of
 * processes that ended already (processRoom).
 */
async function placeFor(deps: Deps, ownerGhii: string, asker: RoomAsker, what: What): Promise<{ end: NegotiationRecord[] } | { refusal: RoomRefusal }> {
    const limit = maxProcessesPerParticipant(deps.config);
    const end: NegotiationRecord[] = [];
    const count = () => processRoom(deps.storage, ownerGhii, asker.id, limit, { chosen: asker.chosen, ...(end.length ? { without: new Set(end.map(keyOf)) } : {}) });
    let room = await count();
    if (!room) return { end };
    const [negotiations, transfers] = await Promise.all([listNegotiations(deps.storage, ownerGhii), listTransfers(deps.storage, ownerGhii)]);
    const chosen = chosenParticipants(negotiations, transfers);
    const askerChosen = asker.chosen || chosen.has(asker.id);
    const host = didWebHost(asker.id);
    const old = negotiations.filter(unanswered).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    const cap: Record<RoomFull, number> = { participant: limit, host: limit, newcomers: MAX_NEWCOMER_PROCESSES, provider: MAX_LIVE_PROCESSES };
    // Which of them give a place in the share that is full.
    const gives: Record<RoomFull, (n: NegotiationRecord) => boolean> = {
        participant: n => n.participantId === asker.id,
        host: n => !chosen.has(n.participantId) && didWebHost(n.participantId) === host,
        newcomers: n => !chosen.has(n.participantId),
        provider: n => askerChosen || !chosen.has(n.participantId),
    };
    // A place in one share may need one in the next: each turn adds at least one request to `end`, or answers.
    while (room) {
        const { full, live }: { full: RoomFull; live: number } = room;
        const needed = live - cap[full] + 1;
        const more = old.filter(n => !end.includes(n) && gives[full](n)).slice(0, needed);
        if (more.length < needed) return { refusal: refusalOf(deps.config, room, what) };
        end.push(...more);
        room = await count();
    }
    return { end };
}

/** End the requests nobody answered whose places a new one takes. */
async function endUnanswered(deps: Deps, end: readonly NegotiationRecord[]): Promise<void> {
    for (const n of end) {
        const moved = await move(deps, n, ['REQUESTED'], 'TERMINATED', 'unanswered', 'provider', { waitingForOwner: false, endedReason: UNANSWERED_REASON }, unanswered);
        if (!moved) continue;
        // A call that made its agreement and stopped left grants: they end with the request.
        if (moved.agreeing) await clearUnfinished(deps, moved, 'dsp-terminated');
        later(() => sendTermination(deps, moved, 'UNANSWERED', UNANSWERED_REASON));
    }
}

/** How long the count and the write of one process may take, and how long a request waits for its turn. */
const ROOM_STAND_MS = 30_000;
const ROOM_WAIT_MS = 15_000;
const BUSY: RoomRefusal = {
    status: 503, code: 'TRY_AGAIN',
    reason: 'This provider takes many requests at this moment, and yours did not get its turn. Nothing was stored. Send the same request again in a moment.',
};

/** The requests of one owner in this process, one after the other. */
// process-local: it only keeps this process's own callers from trying the lock all at once; takeLock is what holds between processes.
const turns = new Map<string, Promise<void>>();

async function inTurn<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const before = turns.get(key) ?? Promise.resolve();
    let done: () => void = () => undefined;
    const over = new Promise<void>(r => { done = r; });
    const mine = before.then(() => over);
    turns.set(key, mine);
    await before;
    try {
        return await fn();
    } finally {
        done();
        if (turns.get(key) === mine) turns.delete(key);
    }
}

/**
 * Write a new process with `write` when there is a place for it. Null: it is written. Otherwise nothing is, and
 * the refusal says why.
 */
export async function openInRoom(deps: Deps, ownerGhii: string, asker: RoomAsker, what: What, write: () => Promise<unknown>): Promise<RoomRefusal | null> {
    // Refused before the lock when there is no place: a participant past its limit does not hold the others up.
    const first = await placeFor(deps, ownerGhii, asker, what);
    if ('refusal' in first) return first.refusal;
    const until = Date.now() + ROOM_WAIT_MS;
    return inTurn(ownerGhii, async () => {
        const lock = Date.now() < until && await takeLock('dataspace-room', ownerGhii, { standMs: ROOM_STAND_MS, waitMs: until - Date.now() });
        if (!lock) return BUSY;
        try {
            let place = await placeFor(deps, ownerGhii, asker, what);
            if ('end' in place && place.end.length) {
                await endUnanswered(deps, place.end);
                // The owner may have answered one of them meanwhile, so its place is not free.
                place = await placeFor(deps, ownerGhii, asker, what);
                if ('end' in place && place.end.length) return BUSY;
            }
            if ('refusal' in place) return place.refusal;
            await write();
            return null;
        } finally {
            await lock.release();
        }
    });
}
