/**
 * @file src/services/reuse/receipts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The records of who uses what: the user's receipts, and the maker's view of the uses of
 *   their material.
 *
 *   THE USER'S SIDE is the user's own data: `reuse.receipts.<month>` in the account's service namespace
 *   (services/service-records.ts), so no app or agent rewrites a receipt, and the receipts go with the
 *   account's export and its erasure. One record holds a month; a full one gets a second beside it, and
 *   no receipt is dropped.
 *
 *   THE MAKER'S SIDE is one record per material in the node's own namespace, `reuse.uses.<owner>.<hash>`.
 *   It holds which account each use belongs to, because a withdrawal has to be told to them, and the
 *   maker may learn a name only when the user allowed it or paid (Jouni, 2026-12-24). So the record is not
 *   the maker's to read or export: usesOfMine() builds what the maker sees, without the names.
 *
 *   The same material, version, work and purpose is one use, however many times it is taken: an agent
 *   that runs its job again gets the same receipt, and the maker's count does not grow.
 * @structure addReceipt · listReceipts · removeReceipt · recordUse · uncountUse · usesOfMine · readMaterialUses · changeMaterialUses · forgetReuseOf · materialKey
 * @usage
 *   const { receipt, first } = await addReceipt(storage, ownerGhii, draft);
 *   await recordUse(deps, { material: 'pkg:alice/prices', owner: 'alice', ... }, entry);
 * @version-history
 *   v1.1.0 — 2026-12-24 — A receipt of a free material that was not used after all can be removed.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { localAccountName } from '../../utils/gaii.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { serviceRecords } from '../service-records.js';
import { REUSE_LIMITS, type MaterialUses, type Receipt, type ReuseDeps, type UseEntry } from './contract.js';

interface MonthRecord { receipts: Receipt[] }
const parseMonth = (v: unknown): MonthRecord | null =>
    (v && typeof v === 'object' && Array.isArray((v as MonthRecord).receipts) ? v as MonthRecord : null);
const books = (storage: Storage) => serviceRecords<MonthRecord>(storage, 'reuse.receipts.', { parse: parseMonth });

const sameUse = (a: Receipt, b: Receipt): boolean =>
    a.material.id === b.material.id && a.material.version === b.material.version && a.work === b.work && a.purpose === b.purpose
    && a.by === b.by && a.name_visible === b.name_visible && [...a.uses].sort().join() === [...b.uses].sort().join();

/** Every receipt of the account, newest first. */
export async function listReceipts(storage: Storage, ownerGhii: string): Promise<Receipt[]> {
    const all = (await books(storage).list(ownerGhii)).flatMap(r => r.value.receipts);
    return all.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** Keep the receipt, or answer the one the same use already has. */
export async function addReceipt(storage: Storage, ownerGhii: string, receipt: Receipt): Promise<{ receipt: Receipt; first: boolean }> {
    const earlier = (await listReceipts(storage, ownerGhii)).find(r => sameUse(r, receipt));
    if (earlier) return { receipt: earlier, first: false };
    const month = receipt.at.slice(0, 7);
    for (let part = 1; ; part++) {
        let same: Receipt | undefined;
        let full = false;
        // Decided on the live record: two takes at the same moment meet here, and the second one finds the first.
        await books(storage).update(ownerGhii, part === 1 ? month : `${month}.${part}`, live => {
            const receipts = live?.receipts ?? [];
            same = receipts.find(r => sameUse(r, receipt));
            full = !same && receipts.length >= REUSE_LIMITS.receiptsPerRecord;
            return same || full ? { receipts } : { receipts: [...receipts, receipt] };
        });
        if (same) return { receipt: same, first: false };
        if (!full) return { receipt, first: true };
    }
}

/** Take one free receipt out of the account's book. Null when there is none with this id, or it was paid. */
export async function removeReceipt(storage: Storage, ownerGhii: string, id: string): Promise<Receipt | null> {
    const month = (await books(storage).list(ownerGhii)).find(r => r.value.receipts.some(x => x.id === id && !x.paid));
    if (!month) return null;
    let gone: Receipt | undefined;
    await books(storage).update(ownerGhii, month.key, live => {
        const receipts = live?.receipts ?? [];
        gone = receipts.find(r => r.id === id && !r.paid);
        return { receipts: receipts.filter(r => r !== gone) };
    });
    return gone ?? null;
}

const USES_PREFIX = 'reuse.uses.';
const TAG = 'reuse';
const systemOf = (nodeId: string): string => `system@${nodeId}`;

/** The record key of one material. The owner's name is in it, so a maker's materials are one prefix. */
export function materialKey(owner: string, material: string): string {
    return `${USES_PREFIX}${owner}.${createHash('sha256').update(material).digest('hex').slice(0, 32)}`;
}

const parseUses = (v: unknown): MaterialUses | null =>
    (v && typeof v === 'object' && Array.isArray((v as MaterialUses).entries) ? v as MaterialUses : null);

/** Count one use for the maker. The same use id counts once. */
export async function recordUse(
    deps: ReuseDeps, m: { owner: string; material: string; title: string; licence: string | null; version: string | null }, entry: UseEntry,
): Promise<void> {
    await updateRecord<MaterialUses | null>(deps.storage, systemOf(deps.config.nodeId), materialKey(m.owner, m.material), parseUses, live => {
        if (live?.entries.some(e => e.id === entry.id)) return UNCHANGED;
        const holders = { ...(live?.holders ?? {}), [entry.who]: entry.at };
        const names = Object.keys(holders);
        if (names.length > REUSE_LIMITS.holders) delete holders[names.reduce((a, b) => (holders[a]! <= holders[b]! ? a : b))];
        return {
            ...(live ?? {}), material: m.material, title: m.title, licence: m.licence, version: m.version,
            total: (live?.total ?? 0) + 1, entries: [entry, ...(live?.entries ?? [])].slice(0, REUSE_LIMITS.usesKept), holders,
        };
    }, { tag: TAG });
}

/** The use was not one: out of the maker's count, and out of the accounts a notice goes to when it was their only use. */
export async function uncountUse(deps: ReuseDeps, m: { owner: string; material: string }, id: string): Promise<void> {
    await changeMaterialUses(deps.storage, deps.config.nodeId, m.owner, m.material, live => {
        const use = live.entries.find(e => e.id === id);
        if (!use || use.paid) return null;
        const entries = live.entries.filter(e => e !== use);
        const { [use.who]: at, ...others } = live.holders;
        const last = entries.find(e => e.who === use.who)?.at;
        return { ...live, total: Math.max(0, live.total - 1), entries, holders: last ? { ...others, [use.who]: last } : at === use.at ? others : live.holders };
    });
}

/** One material as its maker sees it: how many uses, for what, and a name only where it may be shown. */
export interface MaterialUsesView {
    material: string; title: string; licence: string | null; total: number; accounts: number; last_used: string | null;
    uses: Array<{ at: string; purpose: string; work: string | null; uses: string[]; version: string | null; who: string | null; paid: boolean }>;
}

/** The uses of the materials one account made, the most recently used first. */
export async function usesOfMine(deps: ReuseDeps, owner: string, opts: { material?: string; limit: number }): Promise<MaterialUsesView[]> {
    const rows = await deps.storage.listMemory(systemOf(deps.config.nodeId), { prefix: `${USES_PREFIX}${owner}.` });
    return rows.map(r => parseUses(r.value)).filter((m): m is MaterialUses => !!m && (!opts.material || m.material === opts.material)).map(m => ({
        material: m.material, title: m.title, licence: m.licence, total: m.total,
        accounts: Object.keys(m.holders).length, last_used: m.entries[0]?.at ?? null,
        uses: m.entries.slice(0, opts.limit).map(e => ({
            at: e.at, purpose: e.purpose, work: e.work, uses: e.uses, version: e.version,
            who: e.name_visible || e.paid ? e.who : null, paid: e.paid === true,
        })),
    })).sort((a, b) => ((a.last_used ?? '') < (b.last_used ?? '') ? 1 : -1));
}

/** The record of one material, for the notices (./notices.ts). */
export async function readMaterialUses(deps: Pick<ReuseDeps, 'storage'>, nodeId: string, owner: string, material: string): Promise<MaterialUses | null> {
    return parseUses((await deps.storage.getMemory(systemOf(nodeId), materialKey(owner, material)))?.value);
}

/** Change the record of one material; `change` answers null to leave it. True when this call wrote it. */
export async function changeMaterialUses(
    storage: Storage, nodeId: string, owner: string, material: string, change: (live: MaterialUses) => MaterialUses | null,
): Promise<boolean> {
    let wrote = false;
    await updateRecord<MaterialUses | null>(storage, systemOf(nodeId), materialKey(owner, material), parseUses, live => {
        const next = live ? change(live) : null;
        wrote = next !== null;
        return next ?? UNCHANGED;
    }, { tag: TAG });
    return wrote;
}

/**
 * The account erasure: the records of the person's own material go, and the person goes out of the
 * records of other makers' material. A maker's count stays, because a number names nobody. The person's
 * receipts are in their service namespace, which the erasure removes whole.
 */
export async function forgetReuseOf(storage: Storage, nodeId: string, ghii: string): Promise<number> {
    const owner = localAccountName(ghii);
    const own = `${USES_PREFIX}${owner}.`;
    let n = 0;
    const { items } = await listAllMemoryPages(storage, { prefix: USES_PREFIX });
    for (const row of items) {
        if (row.ownerGaii !== systemOf(nodeId)) continue;
        if (row.key.startsWith(own)) { if (await storage.deleteMemory(row.ownerGaii, row.key)) n++; continue; }
        const names = (m: MaterialUses | null): boolean => !!m && (ghii in m.holders || m.entries.some(e => e.who === ghii));
        if (!names(parseUses(row.value))) continue;
        await updateRecord<MaterialUses | null>(storage, row.ownerGaii, row.key, parseUses, live => {
            if (!live || !names(live)) return UNCHANGED;
            const { [ghii]: _gone, ...holders } = live.holders;
            void _gone;
            return { ...live, holders, entries: live.entries.filter(e => e.who !== ghii) };
        }, { tag: TAG });
        n++;
    }
    return n;
}
