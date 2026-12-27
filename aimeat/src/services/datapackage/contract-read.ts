/**
 * @file src/services/datapackage/contract-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The EXCHANGE contract as an admission path of a data package read (plan doc-mvwxcas3dom3,
 *   D5.3): the paid feed that routes/odata.ts said would be built. One decision for every read surface
 *   of a package, asked after the outside-party step (routes/party-read.ts) found no party credential:
 *   the REST package reads and the OData feed (routes/package-reader.ts), the MCP tool
 *   aimeat_datapackage_export and the MCP resource aimeat://datapackage/{owner}/{name}
 *   (mcp/core-datapackage.ts, mcp/datapackage-resource.ts), and a package file at GET /v1/pub
 *   (routes/storage-files.ts). contractReadOf answers the reader and its `charge`; every surface asks it
 *   and none decides a contract read itself (decision 2 of 2026-12-14, coherence review C3).
 *
 *     1. The package's owner, and a reader the package's audience already admits, read as before and
 *        are never charged: a contract buys access the reader does not have, not a second bill for
 *        access it has. So a sold package is one whose audience is narrower than its buyers.
 *     2. Otherwise an account (the buyer, or the buyer's agent or app) holding a live entitlement on the
 *        package's coordinate (services/exchange/datapackage.ts) is admitted by it: the reader names the
 *        package and the versions of the interface the contract pins, a read without a version reads the
 *        newest of them, and another version is refused (403 VERSION_NOT_IN_CONTRACT).
 *     3. A data read admitted so (an OData entity set, a row window, a CSV) is metered and charged through
 *        the chokepoint every metered call shares (services/metered/access.ts), after the rows were read
 *        and before they are sent: a read that fails or is refused is not charged, and a budget cap or
 *        an inactive contract answers 402 as the extension paywall does.
 *   A paused or revoked contract admits nothing; an exhausted one still opens the descriptor, so its
 *   holder learns the budget is spent from the 402 of the data read.
 * @structure ContractReadAuth · ContractReadAnswer · contractReaderFor · ChargeAnswer · ContractRead ·
 *   ContractReadDecision · contractReadOf · contractReadOfRef · contractReadOfFile · meterPackageRead ·
 *   meteredReadAnswer
 * @usage
 *   const c = await contractReadOf(deps, req.auth, { owner, name, version });
 *   if (c?.ok) { ...read the rows as c.reader...; const paid = await c.charge(); if (!paid.ok) refuse(paid); }
 * @version-history
 *   2026-12-24 — A work's file of a shared collection is a data read, charged as the CSV is (content reuse).
 *   2026-12-14 — contractReadOf, contractReadOfRef and contractReadOfFile: the contract decision and the
 *     meter of one data read in one place, which REST, OData, the MCP tool, the MCP resource and GET
 *     /v1/pub all ask; the session facts and the charge moved here from routes/package-reader.ts.
 *     meteredReadAnswer: a metered read's outcome as go-on or a refusal with status, code and message,
 *     for every surface (decision 2 of 2026-12-14, coherence review C3).
 *   v1.0.1 — 2026-11-01 — The version and the withdrawal come from the service's record
 *     (trustedPackageOf), not the pointer (WP9e).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D5.3).
 */
import type { StoreDeps } from './store.js';
import type { DatapackageReader } from '../datapackage-record/audience.js';
import { datapackageReadable } from '../datapackage-record/audience.js';
import { trustedPackageOf } from '../datapackage-record/audience-record.js';
import { bare } from '../datapackage-record/contract.js';
import { readEntitlementForCall, type MeteredEntitlement } from '../metered/entitlements.js';
import { authoriseMeteredCall, type MeteredOutcome } from '../metered/access.js';
import { datapackageCoordinate } from '../exchange/datapackage.js';
import { contractVersionHashes } from '../datapackage-record/contract-hashes.js';
import { resolveIdentity, isForeignPrincipal, localAccountOf } from '../../utils/gaii.js';
import { meteredRefusalText } from '../extension-access/metered-response.js';
import { logger } from '../../utils/logger.js';
import type { AimeatConfig } from '../../config.js';
import { PACKAGE_FILE_RE } from './file-read.js';

/** The facts of a verified token this decision reads. `app_grant` names an app grant's session, for the meter. */
export interface ContractReadAuth {
    sub: string; owner: string; roles: string[]; scopes?: string[]; anonymous?: boolean; federated?: boolean;
    app_grant?: string | null;
}

export type ContractReadAnswer =
    | null
    | { ok: true; reader: DatapackageReader; version: string; entitlement: MeteredEntitlement }
    | { ok: false; status: 403 | 409; code: string; message: string };

/** Decide the contract half of one read, without its meter (contractReadOf adds it). Null: no contract applies, the ordinary rules decide. */
async function contractReaderFor(
    deps: StoreDeps, auth: ContractReadAuth | undefined | null, target: { owner: string; name: string; version?: string },
): Promise<ContractReadAnswer> {
    if (!auth?.sub || auth.anonymous || isForeignPrincipal(auth)) return null;
    if (auth.owner === target.owner) return null;
    const { storage, config } = deps;
    const ownerGhii = `${target.owner}@${config.nodeId}`;
    // The version, the withdrawal and the audience are the service's record (./audience-record.ts).
    const pkg = await trustedPackageOf(storage, config.nodeId, ownerGhii, target.name);
    if (!pkg?.trusted.current || pkg.trusted.withdrawnAt) return null;
    // A reader the audience admits reads as before, uncharged.
    if (await datapackageReadable(storage, ownerGhii, pkg.trusted.visibility ?? 'public', auth, target.name)) return null;
    const coord = datapackageCoordinate(target.owner, target.name);
    const principal = resolveIdentity(auth, config.nodeId);
    const ent = await readEntitlementForCall(storage, principal, coord.ext, coord.action);
    if (!ent || ent.state === 'revoked' || ent.state === 'paused' || ent.surface?.kind !== 'datapackage') return null;
    const versions = await contractVersionHashes(storage, ownerGhii, target.name, ent.surface.ifaceVersion);
    if (!versions.length) {
        return { ok: false, status: 409, code: 'NO_VERSION_IN_CONTRACT', message: `No stored version of this package has the schemas of interface v${ent.surface.ifaceVersion}, which your contract covers. Ask the provider, or accept the current listing.` };
    }
    let version = versions[0]!;
    if (target.version) {
        const asked = versions.find(v => bare(v) === bare(target.version!));
        if (!asked) return { ok: false, status: 403, code: 'VERSION_NOT_IN_CONTRACT', message: `Your contract covers the versions with the schemas of interface v${ent.surface.ifaceVersion}; ${target.version} is not one of them.` };
        version = asked;
    }
    return {
        ok: true, version, entitlement: ent,
        reader: {
            sub: auth.sub, owner: auth.owner, roles: [...auth.roles], scopes: [...(auth.scopes ?? [])],
            contract: { ownerGhii, packageName: target.name, entitlementId: ent.entitlementId, versions },
        },
    };
}

/** A metered read's answer: go on, or the refusal to send (402 for a spent budget or an inactive contract). */
export type ChargeAnswer = { ok: true } | { ok: false; status: number; code: string; message: string };

/** A read the contract admits: the reader to open the package as, the version it reads, and its meter. */
export interface ContractRead {
    ok: true;
    reader: DatapackageReader;
    /** The version the read opens: the one asked for, else the newest the contract covers. */
    version: string;
    entitlement: MeteredEntitlement;
    /**
     * Meter and charge one DATA read (a row window, a CSV, an OData entity set, an MCP export of rows or
     * the MCP resource's sample rows), called after the rows were read and before they are sent, so a
     * failed or refused read is never charged. A descriptor read does not call it.
     */
    charge: () => Promise<ChargeAnswer>;
}

/** Null: no contract applies, the ordinary rules decide. A refusal: the contract holder asked for what it does not cover. */
export type ContractReadDecision = null | ContractRead | { ok: false; status: 403 | 409; code: string; message: string };

/**
 * The contract half of one read on any surface, with the meter of its data read: the one decision REST,
 * OData, the MCP tool, the MCP resource and GET /v1/pub ask. `auth` is the session that reads (an
 * account, its agent or its app); the meter charges the contract it holds.
 */
export async function contractReadOf(
    deps: StoreDeps, auth: ContractReadAuth | undefined | null, target: { owner: string; name: string; version?: string },
): Promise<ContractReadDecision> {
    const c = await contractReaderFor(deps, auth, target);
    if (!c || !c.ok) return c;
    // contractReaderFor admits no read without a session, so `auth` is here.
    if (!auth) return null;
    const caller = resolveIdentity(auth, deps.config.nodeId);
    const session = { roles: [...auth.roles], scopes: [...(auth.scopes ?? [])], appGrantId: auth.app_grant ?? null };
    const label = `pkg:${target.owner}/${target.name}`;
    return {
        ...c,
        charge: async () => meteredReadAnswer(await meterPackageRead(deps, { caller, owner: target.owner, name: target.name, session }), label, deps.config),
    };
}

/** contractReadOf for a reference `pkg:owner/name[@sha256:…]` (the MCP surfaces). Null for a reference of no account on this node. */
export async function contractReadOfRef(
    deps: StoreDeps, auth: ContractReadAuth | undefined | null, ref: { ownerGhii: string; name: string; contentHash?: string },
): Promise<ContractReadDecision> {
    const owner = localAccountOf(ref.ownerGhii);
    if (!owner) return null;
    return contractReadOf(deps, auth, { owner, name: ref.name, ...(ref.contentHash ? { version: ref.contentHash } : {}) });
}

/**
 * contractReadOf for a stored file of a package at GET /v1/pub: the pointer, a version's descriptor or
 * a resource CSV (`key` under `datapkg/`). A resource CSV, or a work's file of a shared collection, is a
 * data read and charged; the pointer
 * and the descriptor are not, as for an outside party (routes/pub-party-read.ts). Null for a key that
 * names no package file.
 */
export async function contractReadOfFile(
    deps: StoreDeps, auth: ContractReadAuth | undefined | null, ownerGhii: string, key: string,
): Promise<ContractReadDecision> {
    const m = PACKAGE_FILE_RE.exec(key);
    if (!m) return null;
    const c = await contractReadOfRef(deps, auth, { ownerGhii, name: m[1]!, ...(m[2] ? { contentHash: `sha256:${m[2]}` } : {}) });
    // The table, or a work of a shared collection (services/reuse/share.ts): both are what the buyer pays for.
    if (!c?.ok || key.endsWith('.csv') || m[3]?.startsWith('files/')) return c;
    return { ...c, charge: async () => ({ ok: true }) };
}

/**
 * A metered read's outcome as its surface answers it: go on when it was settled (the beneficiary
 * accrual runs in the background and never fails the read) or the provider reads its own, else the
 * refusal: 402 CONTRACT_REQUIRED for no right, and the chokepoint's own refusal otherwise.
 */
export function meteredReadAnswer(outcome: MeteredOutcome, label: string, config: AimeatConfig): ChargeAnswer {
    if (outcome.kind === 'settled') {
        void outcome.accrue().catch(err => logger.warn('datapackage: the beneficiary accrual of a metered read failed', { label, error: String(err) }));
        return { ok: true };
    }
    if (outcome.kind === 'free_owner') return { ok: true };
    if (outcome.kind === 'no_right') return { ok: false, status: 402, code: 'CONTRACT_REQUIRED', message: `Reading ${label} needs an EXCHANGE contract. Accept its offering first.` };
    return { ok: false, ...meteredRefusalText(outcome, label, config) };
}

/**
 * Meter and charge one data read of a sold package for `caller`: an account's principal, or an outside
 * party's identity (a purchase's prepaid contract). The chokepoint's outcome, which the route renders.
 */
export async function meterPackageRead(
    deps: StoreDeps, args: { caller: string; owner: string; name: string; session?: { roles: string[]; scopes: string[]; appGrantId?: string | null } | null },
): Promise<MeteredOutcome> {
    const coord = datapackageCoordinate(args.owner, args.name);
    return authoriseMeteredCall({
        config: deps.config, storage: deps.storage, caller: args.caller, session: args.session ?? null,
        product: { ext: coord.ext, action: coord.action, label: `pkg:${args.owner}/${args.name}`, providerOwner: args.owner },
    });
}
