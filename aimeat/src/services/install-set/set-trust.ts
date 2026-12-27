/**
 * @file src/services/install-set/set-trust.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which package repositories this node takes packages from because an install set named
 *   them, whether or not package federation is on.
 *
 *   WHY. Package federation (AIMEAT_PACKAGE_FEDERATION_ENABLED) is off by default: a pulled extension
 *   runs code in the sandbox and a pulled app gets an address, so an operator switches the exchange on
 *   deliberately. A customer node set up from an install set was therefore refused its own bundle
 *   unless whoever created it also remembered to switch federation on, which the shop's end-to-end
 *   run found on 2026-09-29. The install set is that deliberate decision already: it names the
 *   repository. Jouni approved on 2026-09-29 that the named repository is always allowed, and nothing
 *   else is.
 *
 *   WHERE IT IS READ. The apply's own pulls say so explicitly (package-pull.ts `installSet`); a later
 *   pull from the same repository, the daily update check among them, is allowed when an applied
 *   install set on this node names that repository (the records in the system namespace below).
 * @structure NS_INSTALL_SETS · installSetRepositories() · rememberClaimedRepository() ·
 *   rememberStartupRecord() · startupRecordPointer()
 * @version-history
 *   2026-12-21 — rememberStartupRecord and startupRecordPointer: the key of the first record the
 *     start-up apply wrote, so the place name of a sold node is read from that one record instead of
 *     from every install-set record of the node (security review portion 29, F-4dd7f187d2).
 *   v1.4.0 — 2026-10-18 — rememberClaimedRepository writes on the record's version (record-cas.ts).
 *   v1.3.0 — 2026-10-10 — The start-up apply's record is recognised by `via: 'startup'`, not by
 *     `applied_by`, which an owner account named "startup" could write (secaudit 2026-10-10, I18).
 *   v1.2.1 — 2026-10-05 — The applying account's operator role is read with isOperatorAccount (secaudit 2026-10, C2).
 *   v1.2.0 — 2026-10-05 — Only an install set an operator applied names a trusted repository; an
 *     owner's own bundle record no longer does (secaudit 2026-10, PKG-9).
 *   v1.1.0 — 2026-10-02 — A repository the operator redeemed a package claim at is trusted the same way
 *     (package sale design, phase 3).
 *   v1.0.0 — 2026-09-29 — Initial (install packages: the named repository needs no federation switch).
 */
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

/** The system namespace of the applied install set records (install-set-apply.ts). */
export const NS_INSTALL_SETS = 'install-sets';

/** The record of the repositories this node's operator redeemed a package claim at. */
const CLAIMED_KEY = 'claimed-repositories';

/**
 * The repositories the install sets an OPERATOR applied on this node name, and those its operator
 * claimed a package at. An owner with packages:write writes an install-set record too (an owner's own
 * bundle, install-bundle-owner.ts), and every record used to count, so a non-operator added a node to
 * the sources this node takes packages from with package federation switched off (secaudit 2026-10,
 * PKG-9). A record counts when the account that applied it is an operator.
 */
export async function installSetRepositories(storage: Storage): Promise<Set<string>> {
    const rows = await storage.listMemory(NS_INSTALL_SETS, { prefix: 'install-sets.' });
    const out = new Set<string>();
    const operator = new Map<string, boolean>();
    for (const row of rows) {
        const value = row.value as { bundle?: { node_id?: unknown }; applied_by?: unknown; via?: unknown; accounts_created?: unknown } | undefined;
        const node = value?.bundle?.node_id;
        if (typeof node !== 'string' || !node || typeof value?.applied_by !== 'string') continue;
        // The set the operator configured for this node, applied when it starts (install-set-startup.ts).
        // `via` is written only for that apply. `applied_by === 'startup'` alone is not proof: an owner
        // account named "startup" wrote that value through its own bundle install (secaudit 2026-10-10,
        // I18). A record from before `via` counts when it also carries `accounts_created`, which only
        // applyInstallSet writes; an owner's bundle record (install-bundle-owner.ts) never has it.
        if (value.via === 'startup' || (value.applied_by === 'startup' && Array.isArray(value.accounts_created))) { out.add(node); continue; }
        if (value.applied_by === 'startup') continue;
        const account = localAccountName(value.applied_by);
        if (!operator.has(account)) operator.set(account, isOperatorAccount(await storage.getOwner(account)));
        if (operator.get(account)) out.add(node);
    }
    const claimed = (await storage.getMemory(NS_INSTALL_SETS, CLAIMED_KEY))?.value as { nodes?: unknown } | undefined;
    for (const n of Array.isArray(claimed?.nodes) ? claimed!.nodes as unknown[] : []) if (typeof n === 'string' && n) out.add(n);
    return out;
}

/**
 * Trust a repository the operator redeemed a claim at (package-claims.ts), as an applied install set
 * does: redeeming a code for this node is the same deliberate decision to take packages from it.
 */
export async function rememberClaimedRepository(storage: Storage, nodeId: string): Promise<void> {
    // On the record's version: two repositories trusted at the same moment are both kept.
    await updateRecord(storage, NS_INSTALL_SETS, CLAIMED_KEY,
        (v) => ({ nodes: [...new Set(((v as { nodes?: string[] } | undefined)?.nodes) ?? [])] }),
        (cur) => (cur.nodes.includes(nodeId) ? UNCHANGED : { nodes: [...cur.nodes, nodeId] }),
        { tag: 'claimed-repositories' });
}

/** The record that names the start-up apply's first record (install/place-name.ts reads it). */
const STARTUP_POINTER_KEY = 'startup-record';

/** The pointer: `key` is the start-up apply's first record, null when a read found none yet. */
export interface StartupPointer { key: string | null }

const pointerOf = (v: unknown): StartupPointer | null => {
    const key = (v as { key?: unknown } | undefined)?.key;
    return v && typeof v === 'object' && (key === null || typeof key === 'string') ? { key: key as string | null } : null;
};

/**
 * The start-up apply's first record, by its key. A pointer that names a record already is kept, so
 * the earliest start-up record stays the one that names the place, as the scan it replaces chose.
 * `key: null` (a read that found no start-up record) is replaced.
 */
export async function rememberStartupRecord(storage: Storage, key: string | null): Promise<void> {
    await updateRecord(storage, NS_INSTALL_SETS, STARTUP_POINTER_KEY, pointerOf,
        (cur) => (cur?.key ? UNCHANGED : (cur && cur.key === key ? UNCHANGED : { key })),
        { tag: 'startup-record' });
}

/** The pointer to the start-up apply's first record, or null when none was written yet. */
export async function startupRecordPointer(storage: Storage): Promise<StartupPointer | null> {
    return pointerOf((await storage.getMemory(NS_INSTALL_SETS, STARTUP_POINTER_KEY))?.value);
}
