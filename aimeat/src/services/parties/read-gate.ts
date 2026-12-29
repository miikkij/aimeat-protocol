/**
 * @file src/services/parties/read-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description May a verified outside party read this data package now (plan doc-mvwxcas3dom3, D2.5,
 *   D2.9, D3.2, D3.5, D3.7)? Asked on every read, after ./verify.ts named the party.
 *
 *   IN THIS ORDER, each refusal written to the owner's read log (./activity.ts):
 *     1. the party's rate limit (AIMEAT_PARTY_READS_PER_MINUTE): 429 RATE_LIMITED;
 *     2. a share of this party (bound to its uid) to exactly this package that is active and not
 *        expired: else 403 NOT_SHARED, SHARE_EXPIRED or SHARE_ENDED (revoked, declined, the party
 *        deleted, the package withdrawn);
 *     3. the version: a share that pins one serves that one (a read without a version is pointed at
 *        it), and one without a pin serves the version it was made on, the later ones, and an earlier one
 *        that adds no table, no column and no rows behind figures (../datapackage-record/share-versions.ts); another version is
 *        403 VERSION_NOT_SHARED;
 *     4. the key in the address only for a share that allows it: 403 URL_KEY_NOT_ALLOWED;
 *     5. the terms, when the share requires them: 403 TERMS_NOT_ACCEPTED with the address to accept;
 *     6. for a share an EXCHANGE purchase made, the versions of the purchased interface: 403
 *        VERSION_NOT_IN_CONTRACT for another; the route then meters each data read (plan D5.3).
 *   The answer is a package reader that admits this party to this package and nothing else
 *   (services/datapackage-record/audience.ts): it is never a node account, so the members and organism levels
 *   refuse it, and it carries no owner, so no owner rule reads it as the owner's principal.
 * @structure PartyReadTarget · PartyReadVerdict · shareOfUnversionedRead · shareOfVersion · shareReader ·
 *   partyReadVerdict
 * @usage const v = await partyReadVerdict(deps, ctx, { name, version, what: 'rows' }); if (!v.ok) refuse(v);
 * @version-history
 *   2026-12-29 — A share without a pin no longer opens every earlier version (shareOfVersion, `sharedFrom` on
 *     the reader; Jouni, 2026-12-29).
 *   2026-12-22 — While the owner's account is closed, a party with a purchase reads through the purchased
 *     share only; any other package answers 403 ACCOUNT_DISABLED as before (Jouni, 2026-12-22).
 *   2026-11-08 — shareReader and shareOfUnversionedRead are exported, so the party and visitor listings
 *     build the reader the read builds; a Dataspace agreement's share on a share offer reads only while
 *     the share it stood on is live (secaudit2026nov08 round 14).
 *   v1.4.0 — 2026-11-02 — The reader carries the share's `publicOnly`, so a Dataspace agreement on an open
 *     offer reads what a public reader reads (secaudit2026nov02d round 13).
 *   v1.3.0 — 2026-11-01 — A key a DSP transfer minted reads only the share it names (plan D8.4).
 *   v1.2.0 — 2026-11-01 — A share a purchase made reads the purchased interface's versions only, and the
 *     verdict names its `contract` for the metering (plan D5.3, D5.4).
 *   v1.1.0 — 2026-11-01 — A served read names its version in the read log when it is known (plan D6.4).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D2.5, D2.9, D3.2, D3.5, D3.7).
 */
import type { Storage, ConsentRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { DatapackageReader } from '../datapackage-record/audience.js';
import { bare } from '../datapackage-record/contract.js';
import { OWNER_DEACTIVATED, type PartyContext } from './verify.js';
import { trustedPackageOf } from '../datapackage-record/audience-record.js';
import { sharedVersionOpens } from '../datapackage-record/share-versions.js';
import { packageOfPattern, partySharesOf, sharedFromOf, shareMetaOf, standingShares, type ShareContract } from './shares.js';
import { logPartyRead, takeReadSlot } from './activity.js';
import { contractVersionHashes } from '../datapackage-record/contract-hashes.js';

export interface PartyReadTarget {
    /** The package name. */
    name: string;
    /** The version the request names, if any (sha256:<hex>). */
    version?: string;
    /** What is read, for the log: 'descriptor', 'versions', 'odps', 'rows/<resource>', 'odata', 'file'. */
    what: string;
}

export type PartyReadVerdict =
    | {
        ok: true; reader: DatapackageReader; share: ConsentRecord;
        /** The version to read: the request's, or the share's pinned one when the request named none. */
        version?: string;
        /** Write the served read to the log, with the row count when the endpoint knows it. */
        served: (rows?: number) => void;
        /** The purchase the share delivers, when a purchase made it: its data reads are metered. */
        contract?: ShareContract;
    }
    | { ok: false; status: 403 | 429; code: string; message: string; details?: Record<string, unknown> };

const sameVersion = (a: string, b: string): boolean => bare(a) === bare(b);

/** The share a read that names no version goes through: one without a pin first, else the first. */
export function shareOfUnversionedRead(live: ConsentRecord[]): ConsentRecord {
    return live.find(c => !shareMetaOf(c).pinnedVersion) ?? live[0]!;
}

/**
 * The live share a read of `version` goes through, the first that covers it: one that pins it, or one without
 * a pin that opens it (services/datapackage-record/share-versions.ts). A purchase's share and a `publicOnly`
 * one are taken here and judged where the versions they cover are known. Otherwise the refusal, 403
 * VERSION_NOT_SHARED. The gate of a party and of a visitor (./visitor-read.ts) ask it.
 */
export async function shareOfVersion(
    deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, name: string, live: ConsentRecord[], version: string,
): Promise<{ share: ConsentRecord } | { message: string; details?: { shared_version: string } }> {
    let current: string | undefined;
    let looked = false;
    for (const share of live) {
        const meta = shareMetaOf(share);
        if (meta.pinnedVersion) {
            if (sameVersion(meta.pinnedVersion, version)) return { share };
            continue;
        }
        if (meta.contract || meta.publicOnly) return { share };
        if (!looked) { current = (await trustedPackageOf(deps.storage, deps.config.nodeId, ownerGhii, name))?.trusted.current; looked = true; }
        if (await sharedVersionOpens(deps.storage, ownerGhii, name, sharedFromOf(share), current, version)) return { share };
    }
    const pinned = shareMetaOf(live[0]!).pinnedVersion;
    if (pinned && live.every(c => shareMetaOf(c).pinnedVersion)) return { message: `This share covers version ${pinned} of the package only.`, details: { shared_version: pinned } };
    return {
        message: 'This share does not cover that version. It covers the version that was the newest when the share was made and every later one. '
            + 'The version you asked for is from before that, and it has a table or a column that version does not have, or rows where that version has figures. Read without a version for the newest one, or ask the owner to share this version.',
    };
}

/**
 * The package reader one share admits: the package it names, the version it pins or, without a pin, when it
 * was made (`sharedFrom`), the versions of the purchased interface (`versions`, for a share a purchase made)
 * and `publicOnly`. The read gate and the
 * listings of a party's or a visitor's shares (services/datapackage/visible.ts) build it here, so a list
 * never names what the read through the same share refuses.
 */
export function shareReader(sub: string, ownerGhii: string, name: string, share: ConsentRecord, versions?: string[]): DatapackageReader {
    const meta = shareMetaOf(share);
    return {
        sub,
        party: {
            ownerGhii, packageName: name, shareId: share.id,
            ...(meta.pinnedVersion ? { pinnedVersion: meta.pinnedVersion } : {}), ...(versions ? { versions } : {}),
            ...(meta.publicOnly ? { publicOnly: true } : {}),
            ...(!meta.pinnedVersion && !meta.contract && !meta.publicOnly ? { sharedFrom: sharedFromOf(share) } : {}),
        },
    };
}

/** Decide one read of `target` by the verified party `ctx`. */
export async function partyReadVerdict(
    deps: { storage: Storage; config: AimeatConfig }, ctx: PartyContext, target: PartyReadTarget,
): Promise<PartyReadVerdict> {
    const { storage, config } = deps;
    const what = `${target.name}/${target.what}`;
    const log = (verdict: 'served' | 'refused', share: string | null, extra: { rows?: number; code?: string; version?: string } = {}) =>
        logPartyRead(storage, ctx.ownerGhii, { at: new Date().toISOString(), share, party: ctx.party.name, uid: ctx.party.uid, what, verdict, ...extra });
    const refuse = (status: 403 | 429, code: string, message: string, share: string | null, details?: Record<string, unknown>): PartyReadVerdict => {
        log('refused', share, { code });
        return { ok: false, status, code, message, ...(details ? { details } : {}) };
    };

    if (!takeReadSlot(ctx.party.uid, Math.max(1, config.partyReadsPerMinute ?? 60))) {
        return refuse(429, 'RATE_LIMITED', `This party may make ${config.partyReadsPerMinute ?? 60} reads a minute on this server. Wait a minute and read again.`, null);
    }

    // A key a DSP transfer minted reads the one share its agreement made (plan D8.4).
    const shares = (await partySharesOf(storage, ctx.ownerGhii, ctx.party, config.nodeId))
        .filter(c => packageOfPattern(c.dataPattern) === target.name && (!ctx.keyShare || c.id === ctx.keyShare))
        // While the owner's account is closed the party reads what it bought, through that share only.
        .filter(c => !ctx.ownerClosedSince || !!shareMetaOf(c).contract);
    if (ctx.ownerClosedSince && !shares.length) return refuse(403, 'ACCOUNT_DISABLED', OWNER_DEACTIVATED(ctx.ownerClosedSince), null);
    // A Dataspace agreement's share on a share offer stands only while that share is live (./shares.ts).
    const live = await standingShares(storage, ctx.ownerGhii, shares);
    if (!live.length) {
        if (!shares.length) return refuse(403, 'NOT_SHARED', 'The owner has not shared this data package with you.', null);
        const expired = shares.find(c => c.status === 'expired' || (c.status === 'active' && !!c.expires && Date.parse(c.expires) <= Date.now()));
        if (expired) return refuse(403, 'SHARE_EXPIRED', `Your access to this data package ended on ${expired.expires}. Ask the owner to share it again.`, expired.id);
        return refuse(403, 'SHARE_ENDED', 'The owner ended your access to this data package. Copies you already have stay with you; new reads are refused.', shares[0]!.id);
    }

    let share: ConsentRecord;
    let version = target.version;
    if (version) {
        const found = await shareOfVersion(deps, ctx.ownerGhii, target.name, live, version);
        if (!('share' in found)) return refuse(403, 'VERSION_NOT_SHARED', found.message, live[0]!.id, found.details);
        share = found.share;
    } else {
        share = shareOfUnversionedRead(live);
        version = shareMetaOf(share).pinnedVersion;
    }
    const meta = shareMetaOf(share);
    if (ctx.form === 'url-key' && !meta.allowUrlKey) {
        return refuse(403, 'URL_KEY_NOT_ALLOWED', 'This share does not take the key in the address. Send it as HTTP Basic (user <owner>/<party>, password the key) or get a token at POST /v1/parties/token.', share.id);
    }
    if (meta.termsRequired && !meta.termsAcceptedAt) {
        const acceptUrl = `${config.baseUrl.replace(/\/+$/, '')}/v1/parties/me/shares/${encodeURIComponent(share.id)}/accept`;
        return refuse(403, 'TERMS_NOT_ACCEPTED', `Accept the terms of this share first: what it is for (${share.purpose}) and the licence of the data. POST ${acceptUrl}.`, share.id, { accept_url: acceptUrl, purpose: share.purpose });
    }

    // 6. A share a purchase made reads the versions of the purchased interface (plan D5.3, D5.4): a read
    //    with no version reads the newest of them, another version is refused.
    let versions: string[] | undefined;
    if (meta.contract) {
        versions = await contractVersionHashes(storage, ctx.ownerGhii, target.name, meta.contract.ifaceVersion);
        if (!versions.length) return refuse(403, 'NO_VERSION_IN_CONTRACT', `No stored version of this package has the schemas of interface v${meta.contract.ifaceVersion}, which your purchase covers. Ask the provider.`, share.id);
        if (version && !versions.some(v => sameVersion(v, version!))) {
            return refuse(403, 'VERSION_NOT_IN_CONTRACT', `Your purchase covers the versions with the schemas of interface v${meta.contract.ifaceVersion}; ${version} is not one of them.`, share.id);
        }
        version = version ?? versions[0];
    }

    const reader = shareReader(ctx.partyRef, ctx.ownerGhii, target.name, share, versions);
    const shareId = share.id;
    const readVersion = version;
    // The served entry names the version when the request or the share named one (D6.4).
    return {
        ok: true, reader, share, ...(version ? { version } : {}), ...(meta.contract ? { contract: meta.contract } : {}),
        served: (rows?: number) => log('served', shareId, { ...(rows === undefined ? {} : { rows }), ...(readVersion ? { version: readVersion } : {}) }),
    };
}
