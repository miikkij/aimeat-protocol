/**
 * @file src/services/dataspace/internal/participant.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data space participant as an outside party of a package owner (plan doc-mvwxcas3dom3,
 *   D8.5): kind `dataspace`, credential type `did`, its participant id in `did`. One party per owner per
 *   participant, named `ds-<12 hex of the id's SHA-256>` so the same participant always lands on the
 *   same party, and made when an agreement first materialises (./agreement.ts), never before: a request
 *   the owner declines leaves no party behind. Such a party holds no key the owner hands out; its keys
 *   are minted per transfer (./transfer-token.ts).
 *
 *   ACROSS OWNERS. The catalog asks which owners have this participant as a party (participantParties):
 *   one query for the `parties` records of the node.
 * @structure dataspacePartyName · partyOfParticipant · findParticipantParty · ensureParticipantParty ·
 *   participantParties
 * @usage const p = await ensureParticipantParty(storage, ownerGhii, did, 'dsp:agreement');
 * @version-history
 *   2026-12-23 — A stopped participant is answered 'stopped'; when the places are full, the parties that hold
 *     nothing now give theirs; the parties across owners are one query (security review portion 48,
 *     F-53fa9bb1ea, F-0fd76452ff, F-1e5a14980a).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D8.5).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../../storage/interface.js';
import { PARTIES_KEY, parsePartiesValue, type PartyRecord } from '../../parties/contract.js';
import { newPartyUid } from '../../parties/keys.js';
import { readParties, insertParty, removePartiesWhere } from '../../parties/store.js';
import { isLiveShare, shareMetaOf } from '../../parties/shares.js';
import { liveParticipants } from './store.js';

/** The party name a participant has under every owner. */
export function dataspacePartyName(participantId: string): string {
    return `ds-${createHash('sha256').update(participantId, 'utf8').digest('hex').slice(0, 12)}`;
}

/** The party of this participant among the parties of an owner. */
export const partyOfParticipant = (parties: readonly PartyRecord[], participantId: string): PartyRecord | undefined =>
    parties.find(p => p.kind === 'dataspace' && p.did === participantId);

/** The owner's party for this participant, or undefined. */
export async function findParticipantParty(storage: Storage, ownerGhii: string, participantId: string): Promise<PartyRecord | undefined> {
    return partyOfParticipant((await readParties(storage, ownerGhii)).parties, participantId);
}

/** The most parties one full list gives up at once: one place is enough, and the next agreements need theirs. */
const MAX_FREED_AT_ONCE = 20;

/**
 * Free places among the data space parties of an owner: the oldest ones an agreement made that hold nothing
 * now (no live share, no unexpired key, no open negotiation or transfer) are removed, and made again with
 * their next agreement. A stopped party is never one of them, because its record is the stop.
 */
async function freeIdleParties(storage: Storage, ownerGhii: string): Promise<number> {
    const [{ parties }, live, shares] = await Promise.all([
        readParties(storage, ownerGhii), liveParticipants(storage, ownerGhii), storage.listConsents(ownerGhii, { status: 'active' }),
    ]);
    const sharedWith = new Set(shares.filter(s => isLiveShare(s)).map(s => shareMetaOf(s).partyUid));
    const now = Date.now();
    const idle = (p: PartyRecord): boolean => p.kind === 'dataspace' && !!p.did && p.status === 'active' && p.createdBy.startsWith('dsp:')
        && !p.keys.some(k => !k.expiresAt || Date.parse(k.expiresAt) > now) && !sharedWith.has(p.uid) && !live.has(p.did);
    const uids = new Set(parties.filter(idle).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, MAX_FREED_AT_ONCE).map(p => p.uid));
    return uids.size ? removePartiesWhere(storage, ownerGhii, p => uids.has(p.uid) && idle(p)) : 0;
}

/**
 * The owner's party for this participant, made now when there is none. 'full' when the data space parties of
 * the owner have no place left, 'stopped' when the owner or the operator stopped this participant.
 */
export async function ensureParticipantParty(storage: Storage, ownerGhii: string, participantId: string, createdBy: string): Promise<PartyRecord | 'full' | 'taken' | 'stopped'> {
    const found = await findParticipantParty(storage, ownerGhii, participantId);
    if (found) return found.status === 'active' ? found : 'stopped';
    const at = new Date().toISOString();
    const party: PartyRecord = {
        uid: newPartyUid(), name: dataspacePartyName(participantId), displayName: participantId.slice(0, 120), kind: 'dataspace',
        did: participantId, credential: 'did', status: 'active', createdAt: at, createdBy, keys: [], failedAttempts: 0, lastSeenAt: null,
    };
    let outcome = await insertParty(storage, ownerGhii, party);
    if (outcome === 'full' && await freeIdleParties(storage, ownerGhii)) outcome = await insertParty(storage, ownerGhii, party);
    if (outcome === 'full') return 'full';
    if (outcome === 'exists') {
        // Made by a request beside this one: read it again. A different party under the name is not this participant's.
        const again = await findParticipantParty(storage, ownerGhii, participantId);
        return again ? (again.status === 'active' ? again : 'stopped') : 'taken';
    }
    return party;
}

/** Every owner of this node that has the participant as a party, with the party. */
export async function participantParties(storage: Storage, participantId: string): Promise<Array<{ ownerGhii: string; party: PartyRecord }>> {
    const out: Array<{ ownerGhii: string; party: PartyRecord }> = [];
    for (const rec of await storage.getMemoryByKeysAnyOwner([PARTIES_KEY])) {
        const party = partyOfParticipant(parsePartiesValue(rec.value).parties, participantId);
        if (party && party.status === 'active') out.push({ ownerGhii: rec.ownerGaii, party });
    }
    return out;
}
