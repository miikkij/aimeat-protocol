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
 *
 *   A NEWER VERSION OF THE SAME USE stays on the same receipt (renewReceipt), and the maker's count does
 *   not grow. Under another licence it is another use, with a receipt of its own.
 *
 *   A PROJECT STANDS ON ONE RECEIPT of a material (placeProject): the one of the version that is in it.
 * @structure addReceipt · listReceipts · changeReceipt · renewReceipt · settleReceipt · projectKey · placeProject · receiptAccounts · removeReceipt · recordUse · renewUse · uncountUse · usesOfMine · readMaterialUses · changeMaterialUses · forgetReuseOf · materialKey
 * @usage
 *   const { receipt, first } = await addReceipt(storage, ownerGhii, draft);
 *   await recordUse(deps, { material: 'pkg:alice/prices', owner: 'alice', ... }, entry);
 * @version-history
 *   v1.2.1 — 2026-12-25 — A change of a receipt makes no record again that an erasure removed.
 *   v1.2.0 — 2026-12-24 — A receipt is renewed in place, and knows the projects the material is in.
 *   v1.1.0 — 2026-12-24 — A receipt of a free material that was not used after all can be removed.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { localAccountName } from '../../utils/gaii.js';
import { ownerOfServiceNamespace } from '../../utils/service-namespace.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { serviceRecords } from '../service-records.js';
import { REUSE_LIMITS, type AutoFetch, type MaterialUses, type Receipt, type ReceiptProject, type ReuseDeps, type UseEntry } from './contract.js';

interface MonthRecord { receipts: Receipt[] }
const parseMonth = (v: unknown): MonthRecord | null =>
    (v && typeof v === 'object' && Array.isArray((v as MonthRecord).receipts) ? v as MonthRecord : null);
const RECEIPTS_PREFIX = 'reuse.receipts.';
const books = (storage: Storage) => serviceRecords<MonthRecord>(storage, RECEIPTS_PREFIX, { parse: parseMonth });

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

/** Change one receipt as it is now; `change` answers null to leave it. The receipt after it, or null when there is none. */
export async function changeReceipt(storage: Storage, ownerGhii: string, id: string, change: (live: Receipt) => Receipt | null): Promise<Receipt | null> {
    const month = (await books(storage).list(ownerGhii)).find(r => r.value.receipts.some(x => x.id === id));
    if (!month) return null;
    const state: { now: Receipt | null } = { now: null };
    await books(storage).update(ownerGhii, month.key, live => {
        state.now = null;
        return { receipts: (live?.receipts ?? []).map(r => (r.id === id ? state.now = change(r) ?? r : r)) };
    }, { existingOnly: true });
    return state.now;
}

/** The same use with the material as it is now. Null when it is another use: another licence, a purchase, or no such receipt. */
export async function renewReceipt(storage: Storage, ownerGhii: string, id: string, now: Receipt): Promise<Receipt | null> {
    const state = { same: false };
    const receipt = await changeReceipt(storage, ownerGhii, id, r => {
        state.same = !r.paid && r.material.id === now.material.id && r.terms.licence === now.terms.licence;
        if (!state.same) return null;
        const { newer: _told, ...rest } = r;
        void _told;
        if (r.material.version === now.material.version) return { ...rest, material: now.material, terms: now.terms, credit: now.credit };
        return {
            ...rest, material: now.material, terms: now.terms, credit: now.credit, renewed_at: now.at,
            versions: [...(r.versions ?? []), { version: r.material.version, at: r.renewed_at ?? r.at }].slice(-REUSE_LIMITS.versions),
        };
    });
    return state.same ? receipt : null;
}

/** The account has the newer version on another receipt, so this one offers none. */
export const settleReceipt = (storage: Storage, ownerGhii: string, id: string): Promise<Receipt | null> => changeReceipt(storage, ownerGhii, id, ({ newer: _told, ...rest }) => {
    void _told;
    return rest;
});

/** What makes one project's import of a material: the workspace, and the part of the material taken. */
export const projectKey = (p: Omit<ReceiptProject, 'version' | 'licence'>): string =>
    [p.organism_id, p.ws, p.file ?? '', p.sheet ?? '', p.filter ?? '', (p.columns ?? []).join('\u0001')].join('\n');

/** The material is now in this project, on this receipt. The person's word to fetch new versions follows it from an earlier receipt. */
export async function placeProject(storage: Storage, ownerGhii: string, id: string, project: ReceiptProject): Promise<Receipt | null> {
    const key = projectKey(project);
    const has = (r: Receipt): ReceiptProject | undefined => r.projects?.find(p => projectKey(p) === key);
    const all = await listReceipts(storage, ownerGhii);
    const material = all.find(r => r.id === id)?.material.id;
    const others = all.filter(r => r.id !== id && r.material.id === material && has(r));
    const before = others.map(r => has(r)?.auto).find(Boolean);
    const placed = await changeReceipt(storage, ownerGhii, id, r => {
        const { failed: _failed, ...auto } = has(r)?.auto ?? before ?? {} as Partial<AutoFetch>;
        void _failed;
        return { ...r, projects: [...(r.projects ?? []).filter(p => projectKey(p) !== key), { ...project, ...(auto.by ? { auto: auto as AutoFetch } : {}) }].slice(-REUSE_LIMITS.projects) };
    });
    if (placed) for (const r of others) await changeReceipt(storage, ownerGhii, r.id, live => {
        const { newer, ...rest } = live;
        const projects = live.projects?.filter(p => projectKey(p) !== key);
        // A receipt whose last project went to another receipt has nothing left to fetch a new version for.
        return { ...rest, projects, ...(newer && projects?.length ? { newer } : {}) };
    });
    return placed;
}

/** Every account that has receipts, for the daily round. */
export async function receiptAccounts(storage: Storage): Promise<string[]> {
    const { items } = await listAllMemoryPages(storage, { prefix: RECEIPTS_PREFIX });
    return [...new Set(items.map(r => ownerOfServiceNamespace(r.ownerGaii)).filter((o): o is string => !!o))];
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
    }, { existingOnly: true });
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

/** The same use has another version now; it is not one more use. */
export async function renewUse(deps: ReuseDeps, m: { owner: string; material: string }, id: string, version: string | null): Promise<void> {
    await changeMaterialUses(deps.storage, deps.config.nodeId, m.owner, m.material, live =>
        (live.entries.some(e => e.id === id && e.version !== version) ? { ...live, entries: live.entries.map(e => (e.id === id ? { ...e, version } : e)) } : null));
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
