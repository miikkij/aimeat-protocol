/**
 * @file services/packages/compose/internal/package-withdrawal-record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record of a package group's withdrawn versions: which version, why, who withdrew it,
 *   and whether an operator put it back. One record per group in the system namespace
 *   `package-withdrawals`, which no principal can address. Apart from package-withdrawals.ts, which acts
 *   on the installed copies, so that the status change (package-create.ts) asks it without that weight.
 *
 *   WHO LIFTS IT. A version its own author withdrew is the author's to publish again. A version an
 *   operator withdrew goes back only by an operator (Jouni, 2026-12-26). The record answers which it is,
 *   not the status column: the author may archive the version, and the withdrawal stands.
 * @structure NS_PACKAGE_WITHDRAWALS · Withdrawal · withdrawnVersions() · recordWithdrawal() ·
 *   operatorWithdrawal() · liftWithdrawal() · liftOwnWithdrawal() · allWithdrawals() · renameInWithdrawals()
 * @usage const held = await operatorWithdrawal(storage, pkg); if (held && !caller.isOperator) refuse();
 * @version-history
 *   v1.1.0 — 2026-12-26 — A version its author serves again is no longer listed to other nodes as withdrawn,
 *     and an erasure changes the names in the record (security review portion 63, change-prover).
 *   v1.0.0 — 2026-12-26 — The record moved from package-withdrawals.ts; `was`, `round` and `lifted`, and an
 *     operator's withdrawal is told from the author's own (security review portion 63, decision U4-3).
 */
import type { PackageRecord, Storage } from '../../../../storage/interface.js';
import { updateRecord } from '../../../record-cas.js';

export const NS_PACKAGE_WITHDRAWALS = 'package-withdrawals';

export interface Withdrawal {
    version: string; reason: string; by: string; at: string;
    /** The status the version had, which an operator puts it back to. Absent on a withdrawal from before 2026-12-26. */
    was?: PackageRecord['status'];
    /** 2 or more: this version was put back and withdrawn again, so each copy is acted on once more. */
    round?: number;
    /** Put back by an operator, or by the author who withdrew it: the entry is history and the version is served again. */
    lifted?: { by: string; at: string };
    /** The package's author withdrew it. Written when an erasure takes the names out: the author column gets a pseudonym of its own, so the two no longer compare. */
    own?: true;
}

type VersionOf = Pick<PackageRecord, 'packageGroupId' | 'version' | 'author' | 'status'>;

const key = (groupId: string) => `withdrawn.${groupId}`;

/** The versions map a stored withdrawal record holds, or an empty one. */
function versionsOf(v: unknown): Record<string, Withdrawal> {
    const versions = (v as { versions?: Record<string, Withdrawal> } | undefined)?.versions;
    return versions && typeof versions === 'object' ? versions : {};
}

/** The versions of a group that are withdrawn now, by version. */
export async function withdrawnVersions(storage: Storage, groupId: string): Promise<Record<string, Withdrawal>> {
    const all = versionsOf((await storage.getMemory(NS_PACKAGE_WITHDRAWALS, key(groupId)))?.value);
    return Object.fromEntries(Object.entries(all).filter(([, w]) => !w.lifted));
}

/**
 * Write one change of the group's record on the version it was read at: two versions of one group
 * withdrawn at the same moment both stay in it (F-1396f820f7).
 */
async function change(storage: Storage, groupId: string, edit: (versions: Record<string, Withdrawal>) => Record<string, Withdrawal>): Promise<void> {
    await updateRecord(storage, NS_PACKAGE_WITHDRAWALS, key(groupId),
        (v): { groupId: string; versions: Record<string, Withdrawal> } => ({ groupId, versions: versionsOf(v) }),
        cur => ({ groupId, versions: edit(cur.versions) }),
        { tag: 'package-withdrawal' });
}

/** Whether the package's author made this withdrawal themselves. */
const isOwn = (w: Withdrawal, author: string | undefined): boolean => w.own === true || w.by === author;

/**
 * Whether this entry holds the version for an operator to lift. An entry from before 2026-12-26 has no
 * `was`, and the author could publish such a version again then: on one that is served, the entry is history.
 */
const holdsForOperator = (w: Withdrawal | undefined, pkg: VersionOf): w is Withdrawal =>
    !!w && !w.lifted && !isOwn(w, pkg.author) && (w.was !== undefined || pkg.status === 'withdrawn' || pkg.status === 'archived');

/** Put a withdrawal in the group's record. Answers it as stored: an operator's standing one is not replaced by the author's. */
export async function recordWithdrawal(storage: Storage, pkg: VersionOf, w: Withdrawal): Promise<Withdrawal> {
    let stored = w;
    await change(storage, pkg.packageGroupId, versions => {
        const before = versions[w.version];
        if (w.by === pkg.author && holdsForOperator(before, pkg)) stored = before;
        else stored = before?.lifted ? { ...w, round: (before.round ?? 1) + 1 } : w;
        return { ...versions, [w.version]: stored };
    });
    return stored;
}

/** The standing withdrawal of this version that only an operator lifts, or null. */
export async function operatorWithdrawal(storage: Storage, pkg: VersionOf): Promise<Withdrawal | null> {
    const w = (await withdrawnVersions(storage, pkg.packageGroupId))[pkg.version];
    return holdsForOperator(w, pkg) ? w : null;
}

/** An operator puts a version back. The entry stays as history. */
export async function liftWithdrawal(storage: Storage, groupId: string, version: string, by: string): Promise<void> {
    await change(storage, groupId, versions => (versions[version]
        ? { ...versions, [version]: { ...versions[version], lifted: { by, at: new Date().toISOString() } } }
        : versions));
}

/**
 * The author serves a version again that they withdrew themselves: their entry becomes history, so other
 * nodes are no longer told that the version is withdrawn. An operator's withdrawal beside it stays.
 */
export async function liftOwnWithdrawal(storage: Storage, pkg: VersionOf): Promise<void> {
    const own = (w: Withdrawal | undefined): w is Withdrawal => !!w && !w.lifted && isOwn(w, pkg.author);
    if (!own((await withdrawnVersions(storage, pkg.packageGroupId))[pkg.version])) return;
    await change(storage, pkg.packageGroupId, versions => {
        const w = versions[pkg.version];
        return own(w) ? { ...versions, [pkg.version]: { ...w, lifted: { by: pkg.author, at: new Date().toISOString() } } } : versions;
    });
}

/** Every withdrawal on this node with its group, standing or put back. */
export async function allWithdrawals(storage: Storage): Promise<Array<{ groupId: string; withdrawal: Withdrawal }>> {
    const rows = await storage.listMemory(NS_PACKAGE_WITHDRAWALS, { prefix: key('') });
    return rows.flatMap(row => Object.values(versionsOf(row.value)).map(withdrawal => ({ groupId: row.key.slice(key('').length), withdrawal })));
}

/**
 * Change who the records name: `rename` gets each name with the time written beside it and answers the name
 * to keep. The entries stay, because what was withdrawn and why is about the package, and the author's own
 * is marked as such. Answers how many withdrawals changed.
 */
export async function renameInWithdrawals(storage: Storage, rename: (name: string, at: string) => string): Promise<number> {
    const renamed = (w: Withdrawal, author: string | undefined): Withdrawal => ({ ...w, by: rename(w.by, w.at), ...(isOwn(w, author) ? { own: true } : {}), ...(w.lifted ? { lifted: { ...w.lifted, by: rename(w.lifted.by, w.lifted.at) } } : {}) });
    const changes = (w: Withdrawal): boolean => rename(w.by, w.at) !== w.by || (!!w.lifted && rename(w.lifted.by, w.lifted.at) !== w.lifted.by);
    const hit = (await allWithdrawals(storage)).filter(({ withdrawal }) => changes(withdrawal));
    for (const groupId of new Set(hit.map(h => h.groupId))) {
        const author = (await storage.listVersions(groupId, 1, 0)).versions[0]?.author;
        await change(storage, groupId, versions => Object.fromEntries(Object.entries(versions).map(([v, w]) => [v, renamed(w, author)])));
    }
    return hit.length;
}
