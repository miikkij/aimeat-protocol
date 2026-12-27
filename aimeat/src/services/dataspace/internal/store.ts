/**
 * @file src/services/dataspace/internal/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where DSP negotiations and transfers are kept (plan doc-mvwxcas3dom3, D8.3): one memory
 *   record per process under the owner of the package, `dsp.negotiations.<hex>` and
 *   `dsp.transfers.<hex>` (./contract.ts), each changed on its version (services/record-cas.ts), so a
 *   consumer message and the owner's approval that arrive together both land in order.
 *
 *   THE KEY BUDGET. A process that ended (a negotiation TERMINATED, or FINALIZED with its agreement
 *   ended; a transfer COMPLETED or TERMINATED) more than ARCHIVE_AFTER_DAYS ago is folded into the
 *   owner's monthly archive `dsp.archive.<yyyy-mm>` (a summary line each, 2000 in one record) and its
 *   record deleted. The line of an agreement is always kept: in a full month it takes the place of a
 *   request that made nothing, or goes into the month's next part (`dsp.archive.<yyyy-mm>.2`). The sweep runs at most once an hour per owner, when a new process is made. An owner
 *   holds at most MAX_LIVE_PROCESSES live records; a new request past it is refused, so the 1000-key
 *   budget of an account is never spent by strangers.
 *
 *   THE ROOM (processRoom). A process that ended takes no room: when the owner's records reach
 *   MAX_LIVE_PROCESSES, the ones that ended longest ago fold into the archive at once, so the records
 *   stay within the budget and only live processes refuse a request. One participant holds at most
 *   AIMEAT_DATASPACE_MAX_PROCESSES_PER_PARTICIPANT live ones with one owner, so it cannot take the whole
 *   room and lock the other participants out. The participants nobody chose share more (./room.ts).
 * @structure readNegotiation · readTransfer · createNegotiation · createTransfer · changeNegotiation ·
 *   changeTransfer · listNegotiations · listTransfers · liveProcessCount · chosenParticipants ·
 *   liveParticipants · RoomFull · processRoom · sweepArchive · readArchive
 * @usage const n = await changeNegotiation(storage, owner, hex, cur => ({ ...cur, state: 'AGREED' }));
 * @version-history
 *   2026-12-23 — processRoom looks at the shares of a host and of the newcomers before the whole room, and answers
 *     what the room would be `without` some records (security review portion 48, change-prover round 1).
 *   2026-12-23 — One host with many ids, and the participants nobody chose together, take a share of the room;
 *     the line of an ended agreement is always kept (security review portion 48, F-0fd76452ff, F-f083e8b6e5).
 *   v1.1.0 — 2026-11-02 — processRoom: ended processes take no room and one participant takes a share of
 *     it only (secaudit2026nov02d round 13).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D8.3).
 */
import type { Storage } from '../../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { logger } from '../../../utils/logger.js';
import {
    ARCHIVE_AFTER_DAYS, MAX_LIVE_PROCESSES, MAX_NEWCOMER_PROCESSES, NEGOTIATIONS_PREFIX, TRANSFERS_PREFIX,
    agreementStands, archiveKey, didWebHost, negotiationKey, transferKey,
    type NegotiationRecord, type TransferRecord,
} from '../../dataspace-record/contract.js';

const asNegotiation = (v: unknown): NegotiationRecord | null =>
    v && typeof v === 'object' && typeof (v as NegotiationRecord).providerPid === 'string' ? v as NegotiationRecord : null;
const asTransfer = (v: unknown): TransferRecord | null =>
    v && typeof v === 'object' && typeof (v as TransferRecord).providerPid === 'string' ? v as TransferRecord : null;

export async function readNegotiation(storage: Storage, ownerGhii: string, hex: string): Promise<NegotiationRecord | null> {
    return asNegotiation((await storage.getMemory(ownerGhii, negotiationKey(hex)))?.value);
}

export async function readTransfer(storage: Storage, ownerGhii: string, hex: string): Promise<TransferRecord | null> {
    return asTransfer((await storage.getMemory(ownerGhii, transferKey(hex)))?.value);
}

/** Write a new process record; false when one with the key exists already. */
async function createOnce(storage: Storage, ownerGhii: string, key: string, value: object, tag: string): Promise<boolean> {
    let made = false;
    await updateRecord<object | null>(storage, ownerGhii, key, v => (v && typeof v === 'object' ? v : null), cur => {
        if (cur) { made = false; return UNCHANGED; }
        made = true;
        return value;
    }, { tag });
    return made;
}

export const createNegotiation = (storage: Storage, n: NegotiationRecord, hex: string) =>
    createOnce(storage, n.ownerGhii, negotiationKey(hex), n, 'dsp-negotiation');
export const createTransfer = (storage: Storage, t: TransferRecord, hex: string) =>
    createOnce(storage, t.ownerGhii, transferKey(hex), t, 'dsp-transfer');

/**
 * Change a process record with `change`, which answers the new record or UNCHANGED. Answers the record
 * as written (or as it was, for UNCHANGED), or null when there is none.
 */
async function changeOne<T>(
    storage: Storage, ownerGhii: string, key: string, parse: (v: unknown) => T | null, tag: string,
    change: (cur: T) => T | typeof UNCHANGED,
): Promise<T | null> {
    let after: T | null = null;
    await updateRecord(storage, ownerGhii, key, parse, cur => {
        if (!cur) { after = null; return UNCHANGED; }
        const next = change(cur);
        after = next === UNCHANGED ? cur : next;
        return next === UNCHANGED ? UNCHANGED : next;
    }, { tag });
    return after;
}

export const changeNegotiation = (storage: Storage, ownerGhii: string, hex: string, change: (cur: NegotiationRecord) => NegotiationRecord | typeof UNCHANGED) =>
    changeOne(storage, ownerGhii, negotiationKey(hex), asNegotiation, 'dsp-negotiation', change);
export const changeTransfer = (storage: Storage, ownerGhii: string, hex: string, change: (cur: TransferRecord) => TransferRecord | typeof UNCHANGED) =>
    changeOne(storage, ownerGhii, transferKey(hex), asTransfer, 'dsp-transfer', change);

/** Every negotiation of the owner, newest first. */
export async function listNegotiations(storage: Storage, ownerGhii: string): Promise<NegotiationRecord[]> {
    const rows = await storage.listMemory(ownerGhii, { prefix: NEGOTIATIONS_PREFIX });
    return rows.map(r => asNegotiation(r.value)).filter((n): n is NegotiationRecord => !!n)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Every transfer of the owner, newest first. */
export async function listTransfers(storage: Storage, ownerGhii: string): Promise<TransferRecord[]> {
    const rows = await storage.listMemory(ownerGhii, { prefix: TRANSFERS_PREFIX });
    return rows.map(r => asTransfer(r.value)).filter((t): t is TransferRecord => !!t)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** How many process records the owner holds now, live or waiting for the sweep. */
export async function liveProcessCount(storage: Storage, ownerGhii: string): Promise<number> {
    const [n, t] = await Promise.all([
        storage.listMemoryMeta(ownerGhii, { prefix: NEGOTIATIONS_PREFIX }),
        storage.listMemoryMeta(ownerGhii, { prefix: TRANSFERS_PREFIX }),
    ]);
    return n.length + t.length;
}

/** One line of the monthly archive. */
export interface ArchiveLine {
    kind: 'negotiation' | 'transfer';
    providerPid: string;
    consumerPid: string;
    participantId: string;
    state: string;
    datasetId?: string;
    agreementId?: string;
    shareId?: string;
    createdAt: string;
    endedAt: string;
}

const MAX_ARCHIVE_PER_MONTH = 2000;
/** One part of a month. `notKept`: how many finished processes with no agreement had no place for a line. */
interface ArchivePart { lines: ArchiveLine[]; notKept?: number }
const parseArchive = (v: unknown): ArchivePart => {
    const p = v as Partial<ArchivePart> | null | undefined;
    return { lines: Array.isArray(p?.lines) ? p.lines : [], ...(typeof p?.notKept === 'number' ? { notKept: p.notKept } : {}) };
};
const lastSweep = new Map<string, number>();

/** When a record ended, or null while it is live. */
function endedAt(rec: NegotiationRecord | TransferRecord, kind: 'negotiation' | 'transfer'): string | null {
    if (kind === 'negotiation') {
        const n = rec as NegotiationRecord;
        if (n.state === 'TERMINATED') return n.updatedAt;
        if (n.state === 'FINALIZED' && n.agreementEndedAt) return n.agreementEndedAt;
        return null;
    }
    const t = rec as TransferRecord;
    return t.state === 'COMPLETED' || t.state === 'TERMINATED' ? t.updatedAt : null;
}

/**
 * Fold the owner's processes that ended more than ARCHIVE_AFTER_DAYS ago into the monthly archive and
 * delete their records. At most once an hour per owner unless `force`. Answers how many moved.
 */
export async function sweepArchive(storage: Storage, ownerGhii: string, opts: { force?: boolean; nowMs?: number } = {}): Promise<number> {
    const now = opts.nowMs ?? Date.now();
    if (!opts.force && (lastSweep.get(ownerGhii) ?? 0) > now - 3_600_000) return 0;
    lastSweep.set(ownerGhii, now);
    const cutoff = now - ARCHIVE_AFTER_DAYS * 86_400_000;
    const batches = (await processRows(storage, ownerGhii)).rows.filter(r => r.line && Date.parse(r.line.endedAt) <= cutoff)
        .map(r => ({ key: r.key, line: r.line! }));
    return foldIntoArchive(storage, ownerGhii, batches);
}

/**
 * The participants somebody chose, by the owner's records: the operator gave it a token (static), a trusted
 * issuer vouched for it, it asks for a share the owner made for it, or the owner approved an agreement of it
 * that stands.
 */
export function chosenParticipants(negotiations: readonly NegotiationRecord[], transfers: readonly TransferRecord[]): Set<string> {
    const out = new Set<string>();
    for (const n of negotiations) {
        const live = !endedAt(n, 'negotiation');
        if (n.authMethod === 'static' || n.dataspace || (live && n.offerKind === 'share') || (n.decidedBy && agreementStands(n))) out.add(n.participantId);
    }
    for (const t of transfers) if (t.authMethod === 'static') out.add(t.participantId);
    return out;
}

/** The longest consumer id an archive line keeps: the consumer writes it, and the month is one record. */
const MAX_LINE_ID = 300;

/** One process record of the owner: its key, its participant, and its archive line once it ended. */
interface ProcessRow { key: string; participantId: string; line: ArchiveLine | null }

/** Every process record of the owner, each with its archive line when it ended, and the chosen participants. */
async function processRows(storage: Storage, ownerGhii: string): Promise<{ rows: ProcessRow[]; chosen: Set<string> }> {
    const out: ProcessRow[] = [];
    const negotiations: NegotiationRecord[] = [];
    const transfers: TransferRecord[] = [];
    for (const [prefix, kind] of [[NEGOTIATIONS_PREFIX, 'negotiation'], [TRANSFERS_PREFIX, 'transfer']] as const) {
        for (const row of await storage.listMemory(ownerGhii, { prefix })) {
            const rec = kind === 'negotiation' ? asNegotiation(row.value) : asTransfer(row.value);
            if (!rec) continue;
            if (kind === 'negotiation') negotiations.push(rec as NegotiationRecord); else transfers.push(rec as TransferRecord);
            const ended = endedAt(rec, kind);
            const n = rec as NegotiationRecord;
            out.push({
                key: row.key, participantId: rec.participantId, line: !ended ? null : {
                    kind, providerPid: rec.providerPid, consumerPid: rec.consumerPid.slice(0, MAX_LINE_ID), participantId: rec.participantId, state: rec.state,
                    ...(kind === 'negotiation' ? { datasetId: n.datasetId, ...(n.agreementId ? { agreementId: n.agreementId } : {}), ...(n.materialised ? { shareId: n.materialised.shareId } : {}) } : { agreementId: (rec as TransferRecord).agreementId }),
                    createdAt: rec.createdAt, endedAt: ended,
                },
            });
        }
    }
    return { rows: out, chosen: chosenParticipants(negotiations, transfers) };
}

/** The participants with a negotiation, a standing agreement or a transfer open with the owner now. */
export async function liveParticipants(storage: Storage, ownerGhii: string): Promise<Set<string>> {
    return new Set((await processRows(storage, ownerGhii)).rows.filter(r => !r.line).map(r => r.participantId));
}

/** Whose share of the room is full: the owner's whole room, the participant's, its host's, or the one of all newcomers. */
export type RoomFull = 'provider' | 'participant' | 'host' | 'newcomers';

/**
 * Is there room for one more process of `participantId` with this owner? A process that ended does
 * not take room: when the owner's records reach MAX_LIVE_PROCESSES, the ones that ended longest ago are
 * folded into the archive at once (a summary line each, as the 90-day sweep does), so the key budget
 * stays bounded. Answers null when there is room, 'provider' when the owner holds MAX_LIVE_PROCESSES
 * live ones, and 'participant' when this participant holds `perParticipant` live ones (0: no limit).
 *
 * A participant nobody chose (chosenParticipants, or `who.chosen` for the one asking) shares: the ids of one
 * did:web host hold `perParticipant` together ('host'), and all of them MAX_NEWCOMER_PROCESSES together
 * ('newcomers'). Their shares are looked at before the whole room, so a participant that has no place of its own
 * is never answered 'provider'. `who.without` are the keys of records that would end for the new one: the
 * answer is what the room would be without them, and nothing is folded.
 */
export async function processRoom(
    storage: Storage, ownerGhii: string, participantId: string, perParticipant: number, who: { chosen?: boolean; without?: ReadonlySet<string> } = {},
): Promise<{ full: RoomFull; live: number } | null> {
    const all = await processRows(storage, ownerGhii);
    const rows = all.rows;
    const live = rows.filter(r => !r.line && !who.without?.has(r.key));
    const liveOf = live.filter(r => r.participantId === participantId).length;
    if (perParticipant > 0 && liveOf >= perParticipant) return { full: 'participant', live: liveOf };
    if (!who.chosen && !all.chosen.has(participantId)) {
        const newcomers = live.filter(r => !all.chosen.has(r.participantId));
        const host = didWebHost(participantId);
        const ofHost = host ? newcomers.filter(r => didWebHost(r.participantId) === host).length : 0;
        if (perParticipant > 0 && ofHost >= perParticipant) return { full: 'host', live: ofHost };
        if (newcomers.length >= MAX_NEWCOMER_PROCESSES) return { full: 'newcomers', live: newcomers.length };
    }
    if (live.length >= MAX_LIVE_PROCESSES) return { full: 'provider', live: live.length };
    if (who.without) return null;
    const over = rows.length - MAX_LIVE_PROCESSES + 1;
    if (over > 0) {
        const ended = rows.filter(r => r.line).sort((a, b) => a.line!.endedAt.localeCompare(b.line!.endedAt)).slice(0, over);
        await foldIntoArchive(storage, ownerGhii, ended.map(r => ({ key: r.key, line: r.line! })));
    }
    return null;
}

/** The line of an agreement: it says who had the right to read what and until when, so it is always kept. */
const isAgreementLine = (l: ArchiveLine): boolean => l.kind === 'negotiation' && !!l.agreementId;

/** The record of one part of a month: the first part keeps the month's own key. */
const archivePartKey = (month: string, part: number): string => (part === 1 ? archiveKey(month) : `${archiveKey(month)}.${part}`);

/**
 * Add lines to a month. A part holds MAX_ARCHIVE_PER_MONTH: past it the line of an agreement takes the place
 * of the oldest line that is none, or goes into the month's next part; any other line is counted in
 * `notKept`. A line that is there already is not added again.
 */
async function addToArchive(storage: Storage, ownerGhii: string, month: string, lines: ArchiveLine[]): Promise<void> {
    let left = lines;
    for (let part = 1; left.length; part++) {
        let next: ArchiveLine[] = [];
        let dropped = 0;
        await updateRecord(storage, ownerGhii, archivePartKey(month, part), parseArchive, cur => {
            next = [];
            dropped = 0;
            const have = new Set(cur.lines.map(l => l.providerPid));
            const out = [...cur.lines];
            for (const line of left) {
                if (have.has(line.providerPid)) continue;
                if (out.length < MAX_ARCHIVE_PER_MONTH) { out.push(line); continue; }
                if (!isAgreementLine(line)) { dropped++; continue; }
                const other = out.findIndex(l => !isAgreementLine(l));
                if (other < 0) { next.push(line); continue; }
                out.splice(other, 1);
                out.push(line);
                dropped++;
            }
            const notKept = (cur.notKept ?? 0) + dropped;
            return out.length === cur.lines.length && !dropped ? UNCHANGED : { lines: out, ...(notKept ? { notKept } : {}) };
        }, { tag: 'dsp-archive' });
        if (dropped) logger.warn('dataspace: the monthly archive is full, finished processes that made no agreement are counted, not listed', { owner: ownerGhii, month, dropped });
        left = next;
    }
}

/** Fold ended processes into the monthly archive, then delete their records. Answers how many moved. */
async function foldIntoArchive(storage: Storage, ownerGhii: string, batches: Array<{ key: string; line: ArchiveLine }>): Promise<number> {
    const months = new Map<string, Array<{ key: string; line: ArchiveLine }>>();
    for (const b of batches) {
        const month = b.line.endedAt.slice(0, 7);
        months.set(month, [...(months.get(month) ?? []), b]);
    }
    for (const [month, of] of months) {
        await addToArchive(storage, ownerGhii, month, of.map(b => b.line));
        // After the write, so a stop between the two leaves the record, never neither.
        for (const b of of) await storage.deleteMemory(ownerGhii, b.key, 'dataspace-archive');
    }
    return batches.length;
}

/** The lines of a month, from every part of it. */
export async function readArchive(storage: Storage, ownerGhii: string, month: string): Promise<ArchiveLine[]> {
    const out: ArchiveLine[] = [];
    for (let part = 1; ; part++) {
        const rec = await storage.getMemory(ownerGhii, archivePartKey(month, part));
        if (!rec) return out;
        out.push(...parseArchive(rec.value).lines);
    }
}
