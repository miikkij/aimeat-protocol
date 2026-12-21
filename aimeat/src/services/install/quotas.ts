/**
 * @file src/services/install/quotas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many of a thing one node and one owner may hold.
 *
 *   Three ceilings, and each of them was written out twice for a while: once in the HTTP route and
 *   once in the MCP tool beside it. That is the failure the whole August 2026 audit exists to
 *   prevent, and it is easy to reintroduce while FIXING it — the tool was missing the cap, so the
 *   quickest repair is to paste the cap in, and now the number agrees today and diverges the next
 *   time either copy is touched.
 *
 *   Nobody notices a divergence here quickly. A ceiling is a thing that holds for years and then one
 *   day does not, and the person who raises the limit raises the copy in front of them.
 * @structure
 *   - extensionInstallRefusal() — the node-wide and per-owner extension ceilings
 *   - appQuotaRefusal() — the per-owner published-app ceiling
 *   - cortexInstallRefusal() — the node-wide cortex ceiling
 *   - releaseInstallReservation() — free a reserved name whose install failed, was rolled back or
 *     uninstalled
 *   - releaseOwnerReservations() — free every place an erased account reserved
 *
 *   A PLACE IS RESERVED BY NAME. An install that is about to write passes the name it writes
 *   (`reserve`): the check then counts the installed names together with the names other installs
 *   reserved in the last RESERVE_MS, and reserves this one, on the version of one record
 *   (record-cas.ts updateRecord), so two installs at the same moment cannot both take the last free
 *   place (security review portion 29, F-5b86eef8f8). A reserved name that is installed counts once,
 *   so the extensions one package installs one after another do not count twice. A dry run passes no
 *   name and reserves nothing.
 * @usage
 *   const refusal = await extensionInstallRefusal({ storage, config }, ownerName, isOperator, { reserve: name });
 *   if (refusal) return fail(refusal.message);
 * @version-history
 *   2026-12-21 — releaseInstallReservation: a package install that failed or was rolled back, and a
 *     direct uninstall, free the names reserved at once, so the owner's next install is not refused
 *     for them; releaseOwnerReservations frees an erased account's places.
 *   2026-12-21 — `reserve`: the extension and cortex ceilings reserve the name an install writes, on
 *     the version of the reservation record, so concurrent installs no longer pass the last free place
 *     together (security review portion 29, F-5b86eef8f8). Without `reserve` the check is the old count.
 *   2026-12-17 — extensionInstallRefusal counts from the lean listing, without the action scripts
 *     (security review portion 27, C5).
 *   v1.0.0 — 2026-08-11 — Extracted after the audit's own diff was checked for duplication and these
 *     three were found copied into the tool surface rather than shared.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

export interface QuotaRefusal {
    status: number;
    code: 'LIMIT_EXCEEDED' | 'EXTENSION_LIMIT' | 'QUOTA_EXCEEDED';
    message: string;
}

/** The system namespace of the reservation records; no principal addresses it. */
export const NS_INSTALL_CEILINGS = 'install-ceilings';
/** How long a reserved name counts while its install has not written it: a failed install frees it then. */
export const RESERVE_MS = 120_000;

/** Reserved names, each with the account that reserved it and when. */
type Reservations = Record<string, { owner: string; at: string }>;

const reservationsOf = (v: unknown): Reservations =>
    (v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as Reservations) } : {});

/**
 * Reserve `name` under `key` unless `refusalFor` refuses the count with the reservations still fresh
 * (this name's own left out, so a retry does not count itself). On the record's version: of two
 * reservers at the same moment the second reads the first's reservation and counts it.
 */
async function reserveWithin(
    storage: Storage, key: string, name: string, owner: string, refusalFor: (reserved: Reservations) => QuotaRefusal | null,
): Promise<QuotaRefusal | null> {
    let refused: QuotaRefusal | null = null;
    await updateRecord(storage, NS_INSTALL_CEILINGS, key, reservationsOf, (cur) => {
        const now = Date.now();
        const fresh: Reservations = {};
        for (const [n, r] of Object.entries(cur)) if (n !== name && now - Date.parse(r.at) < RESERVE_MS) fresh[n] = r;
        refused = refusalFor(fresh);
        if (refused) return UNCHANGED;
        return { ...fresh, [name]: { owner, at: new Date(now).toISOString() } };
    }, { tag: 'install-ceiling' });
    return refused;
}

/**
 * Free the reservation of `name`: its install failed or was rolled back, so the place is free at
 * once instead of after RESERVE_MS, and the owner's retry (a package install under fresh names)
 * does not count it. Nothing is written when the name holds no reservation.
 */
export async function releaseInstallReservation(storage: Storage, kind: 'extension' | 'cortex', name: string): Promise<void> {
    await updateRecord(storage, NS_INSTALL_CEILINGS, kind === 'extension' ? 'extensions' : 'cortexes', reservationsOf, (cur) => {
        if (!(name in cur)) return UNCHANGED;
        const rest = { ...cur };
        delete rest[name];
        return rest;
    }, { tag: 'install-ceiling' });
}

/**
 * Free every place the account `owner` reserved, on both ceilings: an account erasure, whose storage
 * cascade deletes the records without passing through an uninstall.
 */
export async function releaseOwnerReservations(storage: Storage, owner: string): Promise<void> {
    for (const key of ['extensions', 'cortexes']) {
        await updateRecord(storage, NS_INSTALL_CEILINGS, key, reservationsOf, (cur) => {
            const rest = Object.fromEntries(Object.entries(cur).filter(([, r]) => r.owner !== owner));
            return Object.keys(rest).length === Object.keys(cur).length ? UNCHANGED : rest;
        }, { tag: 'install-ceiling' });
    }
}

/**
 * May this owner install one more extension?
 *
 * Two ceilings: the node holds at most `extensionMaxInstalled` in total, and one owner at most
 * `maxExtensionsPerOwner`. An operator bypasses the per-owner one and not the node one. Only a NEW
 * name counts against either — replacing your own extension in place adds nothing.
 */
export async function extensionInstallRefusal(
    deps: { storage: Storage; config: AimeatConfig },
    ownerName: string,
    isOperator: boolean,
    opts: { reserve?: string } = {},
): Promise<QuotaRefusal | null> {
    const { storage, config } = deps;
    // A count needs no script (security review portion 27, C5).
    const installed = await storage.listExtensions({ lean: true });
    const refusal = (reserved: Reservations): QuotaRefusal | null => {
        // By name: a reserved name already installed is one extension, not two.
        const all = new Set(installed.map(e => e.name));
        const mine = new Set(installed.filter(e => e.installedBy === ownerName).map(e => e.name));
        for (const [n, r] of Object.entries(reserved)) { all.add(n); if (r.owner === ownerName) mine.add(n); }
        if (all.size >= config.extensionMaxInstalled) {
            return { status: 409, code: 'LIMIT_EXCEEDED', message: `Maximum ${config.extensionMaxInstalled} extensions allowed` };
        }
        if (!isOperator && mine.size >= config.maxExtensionsPerOwner) {
            return { status: 429, code: 'EXTENSION_LIMIT', message: `Maximum ${config.maxExtensionsPerOwner} extensions per owner` };
        }
        return null;
    };
    return opts.reserve ? reserveWithin(storage, 'extensions', opts.reserve, ownerName, refusal) : refusal({});
}

/** May this principal publish or fork one more app? `maxAppsPerAgent` of 0 means no ceiling. */
export async function appQuotaRefusal(
    deps: { storage: Storage; config: AimeatConfig },
    callerGhii: string,
): Promise<QuotaRefusal | null> {
    const { storage, config } = deps;
    if (config.maxAppsPerAgent <= 0) return null;
    const { total } = await storage.listApps({ ownerGaii: callerGhii, limit: 1 });
    if (total >= config.maxAppsPerAgent) {
        return { status: 429, code: 'QUOTA_EXCEEDED', message: `You have reached the maximum of ${config.maxAppsPerAgent} published apps` };
    }
    return null;
}

/** May this node hold one more cortex? Replacing an existing one adds nothing, so pass `isNew`. */
export async function cortexInstallRefusal(
    deps: { storage: Storage; config: AimeatConfig },
    isNew: boolean,
    opts: { reserve?: string; owner?: string } = {},
): Promise<QuotaRefusal | null> {
    const { storage, config } = deps;
    if (!isNew) return null;
    const installed = await storage.listCortexExtensions();
    const refusal = (reserved: Reservations): QuotaRefusal | null => {
        const all = new Set([...installed.map(c => c.name), ...Object.keys(reserved)]);
        if (all.size >= config.cortexMaxInstalled) {
            return {
                status: 413, code: 'QUOTA_EXCEEDED',
                message: `Maximum ${config.cortexMaxInstalled} cortex extensions allowed. Uninstall unused extensions first.`,
            };
        }
        return null;
    };
    return opts.reserve ? reserveWithin(storage, 'cortexes', opts.reserve, opts.owner ?? '', refusal) : refusal({});
}
